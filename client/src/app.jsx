import { t } from './i18n/index.js';
import React, { useState, useEffect, useLayoutEffect, useRef, Suspense } from 'react';
import { useMusicData } from './hooks/useMusicData.js';
import { useTheme } from './hooks/useTheme.js';
import { useLyricsFetcher } from './hooks/useLyricsFetcher.js';
import { useGlobalKeyboardShortcuts } from './hooks/useKeyboard.js';
import { useMediaSession } from './hooks/useMediaSession.js';
import AppSidebar from './components/AppSidebar.jsx';
import ShellEnvironment from './components/ShellEnvironment.jsx';
import MainContent from './components/MainContent.jsx';
import PlayerBar from './components/PlayerBar.jsx';
import FullscreenPlayerSurface from './components/FullscreenPlayerSurface.jsx';
import { createRetryablePlayerImport } from './utils/retryablePlayerImport.js';
import AddToPlaylistModal from './components/AddToPlaylistModal.jsx';
import QuickSongEditDialog from './components/QuickSongEditDialog.jsx';
import { usePlayerStore } from './store/usePlayerStore';
import { useUIStore, showToast } from './store/useUIStore';
import { useShallow } from 'zustand/react/shallow';
import { usePlayerContext } from './hooks/usePlayerContext';
import { useAudioEngine } from './hooks/useAudioEngine';
import { usePlaybackVolume } from './hooks/usePlaybackVolume.js';
import { getShellThemeStyle } from './constants/shellThemes';
import { useCoverAccent } from './hooks/useCoverAccent';
import { useVisualMotionProfile } from './hooks/useVisualMotionProfile';
import { useWakeLock } from './hooks/useWakeLock';
import { clearFullscreenRootScrollLock, setFullscreenRootScrollLock } from './utils/fullscreenRootScroll.js';
import { accountPlaylistsStore, refreshAccountBrowsing } from './accountPlaylists.js';
import { personalLibraryStore } from './personalLibrary.js';
import { createBrowseSync } from './services/accountBrowseSync.js';
import { usePlayStatsStore } from './store/usePlayStatsStore.js';
import { usePlaybackPresentation } from './hooks/usePlaybackPresentation.js';
import { selectHasRenderableWallpaper, useWallpaperStore } from './store/useWallpaperStore.js';
import { toShellAuthSession } from './instance/state.js';
import { parsePathname, parseAppLocation, formatPath, syncBrowserHistory, ensureHistoryScrollEntry, restoreSidebarWorkspaceAfterRejectedBack, SUPPORTED_PAGES, isLyricsWorkspaceRoute } from './utils/navigation.js';
import DrawerErrorBoundary from './components/drawers/DrawerErrorBoundary.jsx';
import DrawerFallbackSurface from './components/drawers/DrawerFallbackSurface.jsx';
import { musicOverviewNeedsBootstrap } from './utils/musicPageState.js';
import { useNativeSpeakerHost } from './instance/speakerHost.js';
import { mountSpeakerOutput } from '../../shared/extensions/web/xiaomi-speaker/client/useSpeakerOutput.js';
import { createLoudnessController } from './utils/loudnessGain.js';
import { useFavoriteSongAction } from './hooks/useFavoriteSongAction.js';
import { canReferenceAccountSong } from './utils/musicSource.js';
import { usePlaybackCheckpointStore } from './store/usePlaybackCheckpointStore.js';
import { useListeningPreferences } from './store/useListeningPreferences.js';

const retryDynamicImport = (importer, retries = 2, delayMs = 600) => async () => {
    try {
        return await importer();
    } catch (error) {
        if (retries <= 0) throw error;
        console.warn('[dynamicImport] 模块加载重试中...', error);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        return retryDynamicImport(importer, retries - 1, Math.round(delayMs * 1.5))();
    }
};

const loadFullScreenPlayer = createRetryablePlayerImport(() => import('./components/FullScreenPlayer.jsx'));
const closeFullScreenPlayer = () => {
    const state = useUIStore.getState();
    state.setIsFullScreenClosing(false);
    state.setIsFullScreen(false);
};
const loadPlaylistDrawer = retryDynamicImport(() => import('./components/PlaylistDrawer.jsx'));
const PlaylistDrawer = React.lazy(loadPlaylistDrawer);
const AccountPlaylistDrawer = React.lazy(retryDynamicImport(() => import('./components/AccountPlaylistDrawer.jsx')));
const BackgroundDrawer = React.lazy(retryDynamicImport(() => import('./components/BackgroundDrawer.jsx')));

const OVERLAY_CLOSE_ORDER = [
    ['quickSongEditId', 'closeQuickSongEdit'],
    ['isAddToPlaylistOpen', 'closeAddToPlaylist'],
    ['isAccountPlaylistOpen', 'setIsAccountPlaylistOpen'],
    ['isPlaylistOpen', 'setIsPlaylistOpen'],
    ['isBackgroundDrawerOpen', 'setIsBackgroundDrawerOpen'],
    ['isFullScreen', 'setIsFullScreen'],
];

const closeTopOverlay = (state) => {
    for (const [openKey, closeKey] of OVERLAY_CLOSE_ORDER) {
        if (!state[openKey]) continue;
        return state[closeKey](false) !== false;
    }
    if (state.isViewingPlaylist) {
        state.closeViewingPlaylist();
        return true;
    }
    if (state.isViewingAdmin) {
        state.setIsViewingAdmin(false);
    }
    return true;
};

const useOpenedOnce = (isOpen) => {
    const [opened, setOpened] = useState(isOpen);
    useEffect(() => {
        if (isOpen) setOpened(true);
    }, [isOpen]);
    return opened || isOpen;
};

export default function App({ validatedSession }) {
    useLayoutEffect(() => {
        const current = useUIStore.getState().authSession;
        if (current.authenticated && current.user?.accountId === validatedSession.user.accountId
            && current.csrfToken === validatedSession.csrfToken) return;
        useUIStore.getState().setAuthSession(toShellAuthSession(validatedSession));
    }, [validatedSession]);
    const {
        currentSong, isPlaying, volume, playlist,
        shouldAutoPlay,
        setPlaylist,
        setAudioRef, togglePlay, playPrev, playNext, setVolume
    } = usePlayerStore(useShallow((state) => ({
        currentSong: state.currentSong,
        isPlaying: state.isPlaying,
        volume: state.volume,
        playlist: state.playlist,
        shouldAutoPlay: state.shouldAutoPlay,
        setPlaylist: state.setPlaylist,
        setAudioRef: state.setAudioRef,
        togglePlay: state.togglePlay,
        playPrev: state.playPrev,
        playNext: state.playNext,
        setVolume: state.setVolume,
    })));

    const { toastMessage, isDarkMode, setIsDarkMode, isFullScreen, setIsFullScreen, isPlaylistOpen, setIsPlaylistOpen, isBackgroundDrawerOpen, setIsBackgroundDrawerOpen, isAccountPlaylistOpen, isArtistDrawerOpen, setIsArtistDrawerOpen, activeArtistData, isAddToPlaylistOpen, quickSongEditId, isViewingAdmin, isViewingPlaylist, closeViewingPlaylist, visualMotionPhase } = useUIStore(useShallow((state) => ({
        toastMessage: state.toastMessage,
        isDarkMode: state.isDarkMode,
        setIsDarkMode: state.setIsDarkMode,
        isFullScreen: state.isFullScreen,
        setIsFullScreen: state.setIsFullScreen,
        isPlaylistOpen: state.isPlaylistOpen,
        setIsPlaylistOpen: state.setIsPlaylistOpen,
        isBackgroundDrawerOpen: state.isBackgroundDrawerOpen,
        setIsBackgroundDrawerOpen: state.setIsBackgroundDrawerOpen,
        isAccountPlaylistOpen: state.isAccountPlaylistOpen,
        isArtistDrawerOpen: state.isArtistDrawerOpen,
        setIsArtistDrawerOpen: state.setIsArtistDrawerOpen,
        activeArtistData: state.activeArtistData,
        isAddToPlaylistOpen: state.isAddToPlaylistOpen,
        quickSongEditId: state.quickSongEditId,
        isViewingAdmin: state.isViewingAdmin,
        isViewingPlaylist: state.isViewingPlaylist,
        closeViewingPlaylist: state.closeViewingPlaylist,
        visualMotionPhase: state.visualMotionPhase,
    })));

    const motionProfile = useVisualMotionProfile(visualMotionPhase);

    const {
        toggleTheme,
        themePreference,
        selectTheme,
        activeShellTheme,
    } = useTheme(isDarkMode, setIsDarkMode);

    const coverAccent = useCoverAccent();
    const hasWallpaper = useWallpaperStore(selectHasRenderableWallpaper);
    const cardBlur = useWallpaperStore((s) => s.cardBlur);
    const cardSaturate = useWallpaperStore((s) => s.cardSaturate);
    const cardOpacity = useWallpaperStore((s) => s.cardOpacity);
    const hasOpenedPlaylistDrawer = useOpenedOnce(isPlaylistOpen);
    const hasOpenedBackgroundDrawer = useOpenedOnce(isBackgroundDrawerOpen);
    const hasOpenedAccountPlaylistDrawer = useOpenedOnce(isAccountPlaylistOpen);

    useEffect(() => {
        if (hasOpenedPlaylistDrawer) return undefined;
        let cancelled = false;
        const preload = () => {
            if (cancelled) return;
            loadPlaylistDrawer().catch(() => {});
        };
        if (typeof window.requestIdleCallback === 'function') {
            const idleId = window.requestIdleCallback(preload, { timeout: 2000 });
            return () => {
                cancelled = true;
                window.cancelIdleCallback?.(idleId);
            };
        }
        const timer = window.setTimeout(preload, 800);
        return () => {
            cancelled = true;
            window.clearTimeout(timer);
        };
    }, [hasOpenedPlaylistDrawer]);

    const audioRef = useRef(null);
    const loudnessControllerRef = useRef(null);
    if (!loudnessControllerRef.current) {
        loudnessControllerRef.current = createLoudnessController();
    }
    const speakerHost = useNativeSpeakerHost(audioRef);
    useEffect(() => {
        if (speakerHost?.isCurrent() && audioRef.current) return mountSpeakerOutput(speakerHost);
    }, [speakerHost]);
    const playbackVolume = usePlaybackVolume({ volume, setVolume, audioRef });
    const { outputEnabled: speakerOutputEnabled, outputError: speakerOutputError } = playbackVolume;
    useEffect(() => {
        if (speakerOutputEnabled && speakerOutputError) showToast(t(speakerOutputError), 6000);
    }, [speakerOutputEnabled, speakerOutputError]);
    const hasInitializedPlaylist = useRef(false);
    const initialRouteRef = useRef(null);
    if (!initialRouteRef.current && typeof window !== 'undefined') {
        initialRouteRef.current = parseAppLocation(window.location);
    }
    const [activePage, setActivePage] = useState(() => {
        const init = initialRouteRef.current;
        if (init?.type === 'explore') return 'discover';
        if (init?.type === 'playlist' && init?.id === 'daily-recommend') return 'home';
        if (init?.type === 'top-songs' || init?.type === 'top-artists') return 'stats';
        if (init?.type === 'playlist' || init?.type === 'album') return 'library';
        return (init && init.type === 'page' && SUPPORTED_PAGES.includes(init.page)) ? init.page : 'home';
    });
    const [activeRoute, setActiveRoute] = useState(() => initialRouteRef.current || { type: 'page', page: 'home' });
    useEffect(() => {
        useUIStore.getState().setActivePage(activePage);
    }, [activePage]);
    const routeScrollPositionsRef = useRef({});
    const routeKeyRef = useRef(typeof window !== 'undefined' ? window.location.pathname + window.location.search : '/home');
    const routeEntryRef = useRef(ensureHistoryScrollEntry());
    const routeNavigationModeRef = useRef('initial');
    const [playbackSessionReady, setPlaybackSessionReady] = useState(false);
    const contentScrollRef = useRef(null);
    const adminReturnRef = useRef({ entryId: '', top: 0 });
    const lastToastRef = useRef('');
    const {
        isPlayerContextReady,
        claimPlayback,
        persistPosition,
        persistPositionThrottled,
        persistSeekPosition,
        restorePosition,
    } = usePlayerContext(audioRef);

    const { audioHandlers } = useAudioEngine({
        audioRef,
        claimPlayback,
        persistPosition,
        persistPositionThrottled,
        persistSeekPosition,
        restorePosition,
    });
    const csrfToken = useUIStore((state) => state.authSession.csrfToken);

    useEffect(() => {
        if (toastMessage) lastToastRef.current = toastMessage;
    }, [toastMessage]);

    useEffect(() => {
        if (audioRef) {
            setAudioRef(audioRef);
        }
    }, [setAudioRef]);

    const {
        myPlaylists,
        likedSongs,
        songsMap,
        isLoading,
        loadError,
        retryMusicData,
        patchMusicSong,
    } = useMusicData();
    const authInitialized = useUIStore((state) => Boolean(state.authSession.initialized));
    const authenticated = useUIStore((state) => Boolean(state.authSession.authenticated));
    const accountId = useUIStore((state) => state.authSession.user?.accountId || null);
    useLayoutEffect(() => {
        usePlayerStore.getState().setQueueContextReady(isPlayerContextReady);
        return () => usePlayerStore.getState().setQueueContextReady(false);
    }, [isPlayerContextReady, accountId, csrfToken]);

    useLayoutEffect(() => {
        if (authInitialized && authenticated) setPlaybackSessionReady(true);
    }, [authInitialized, authenticated]);

    const browseSyncRef = useRef(null);
    const initializingFallbackQueue = useRef(false);
    useLayoutEffect(() => {
        if (authInitialized) void useListeningPreferences.getState().load(useUIStore.getState().authSession);
    }, [authInitialized, authenticated, accountId, csrfToken]);
    useEffect(() => {
        if (!authInitialized) return;
        const subject = authenticated ? accountId : null;
        accountPlaylistsStore.getState().setSubject(subject);
        usePlaybackCheckpointStore.getState().setSubject(subject);
        const playStats = usePlayStatsStore.getState();
        playStats.setSubject(subject);
        if (!subject) return undefined;
        const generation = accountPlaylistsStore.getState().generation;
        let active = true;
        const isCurrent = () => active && accountPlaylistsStore.getState().generation === generation
            && useUIStore.getState().authSession.authenticated
            && useUIStore.getState().authSession.user?.accountId === subject;
        const viewingPlaylistId = () => useUIStore.getState().viewingPlaylistData?.id;
        const check = createBrowseSync({
            subject,
            isCurrent,
            refreshLibrary: async () => {
                const library = personalLibraryStore.getState();
                const refreshPersonal = library.subject === subject && library.status !== 'idle';
                await Promise.all([
                    refreshAccountBrowsing({ afterCurrent: true, playlistId: viewingPlaylistId() }),
                    refreshPersonal ? library.refresh({ fresh: true }) : null,
                ]);
                const currentAccount = accountPlaylistsStore.getState();
                const currentLibrary = personalLibraryStore.getState();
                return currentAccount.status === 'ready' && !currentAccount.error
                    && (!refreshPersonal || (currentLibrary.subject === subject && currentLibrary.status === 'ready'));
            },
        });
        browseSyncRef.current = check;
        const checkWhileActive = () => {
            if (document.visibilityState === 'hidden' || navigator.onLine === false) return;
            void check();
            if (isCurrent()) void usePlaybackCheckpointStore.getState().checkEntryCheckpoint();
        };
        const syncCheckpointOnHide = () => {
            if (document.visibilityState === 'hidden') {
                void usePlaybackCheckpointStore.getState().syncCurrentPlayback({ keepalive: true, silent: true });
            }
        };
        const syncCheckpointOnPageHide = () => {
            void usePlaybackCheckpointStore.getState().syncCurrentPlayback({ keepalive: true, silent: true });
        };
        if (document.visibilityState !== 'hidden' && navigator.onLine !== false) {
            void usePlaybackCheckpointStore.getState().checkEntryCheckpoint();
        }
        void check().finally(() => {
            if (isCurrent() && accountPlaylistsStore.getState().status !== 'error') {
                void refreshAccountBrowsing({ reuse: true, playlistId: viewingPlaylistId() }).catch(() => {});
            }
        });
        document.addEventListener('visibilitychange', checkWhileActive);
        document.addEventListener('visibilitychange', syncCheckpointOnHide);
        window.addEventListener('pagehide', syncCheckpointOnPageHide);
        window.addEventListener('focus', checkWhileActive);
        window.addEventListener('online', checkWhileActive);
        return () => {
            active = false;
            browseSyncRef.current = null;
            document.removeEventListener('visibilitychange', checkWhileActive);
            document.removeEventListener('visibilitychange', syncCheckpointOnHide);
            window.removeEventListener('pagehide', syncCheckpointOnPageHide);
            window.removeEventListener('focus', checkWhileActive);
            window.removeEventListener('online', checkWhileActive);
        };
    }, [accountId, authInitialized, authenticated]);

    useEffect(() => {
        if (!authInitialized || !authenticated || !accountId || !isPlayerContextReady) return undefined;
        void usePlaybackCheckpointStore.getState().tryEntryAutoSync();
        const getQueueSig = (list) => (Array.isArray(list) ? list.map((s) => s?.id || '').join(',') : '');
        return usePlayerStore.subscribe((state, previous) => {
            const checkpoint = usePlaybackCheckpointStore.getState();
            if (initializingFallbackQueue.current || !state.queueContextReady || checkpoint.subject !== accountId) return;
            const songChanged = state.currentSong?.id !== previous.currentSong?.id;
            const queueChanged = getQueueSig(state.playlist) !== getQueueSig(previous.playlist);
            const playbackStarted = state.isPlaying && !previous.isPlaying;
            if (songChanged || queueChanged || playbackStarted) checkpoint.noteLocalQueueOrTrackChange({ songChanged });
        });
    }, [accountId, authInitialized, authenticated, isPlayerContextReady]);

    useEffect(() => {
        if (document.visibilityState !== 'hidden' && navigator.onLine !== false) void browseSyncRef.current?.();
    }, [accountId, authInitialized, authenticated, activeRoute]);

    useEffect(() => {
        if (authenticated && accountId && activePage === 'home') {
            void usePlayStatsStore.getState().synchronizeListeningPreview(50, { reuse: true });
        }
    }, [accountId, activePage, authenticated]);

    const handleNavigate = React.useCallback((page, section) => {
        const targetPage = SUPPORTED_PAGES.includes(page) ? page : 'home';
        const targetPath = formatPath({ type: 'page', page: targetPage,
            ...(targetPage === 'settings' ? { section } : {}),
            ...(targetPage === 'assistant' ? { section } : {}),
            ...(targetPage === 'plugin' ? { section: section || 'list' } : {}),
            ...(targetPage === 'lyrics' ? { section, songId: activeRoute.songId } : {}) });
        const ui = useUIStore.getState();
        if (targetPage === activePage && activeRoute.type === 'page' && formatPath(activeRoute) === targetPath && !ui.isViewingPlaylist && !ui.isArtistDrawerOpen) {
            if (ui.isViewingAdmin) ui.setIsViewingAdmin(false);
            if (contentScrollRef.current) contentScrollRef.current.scrollTop = 0;
            return;
        }
        if (ui.isViewingPlaylist) ui.closeViewingPlaylist();
        if (ui.isViewingAdmin) ui.setIsViewingAdmin(false);
        if (ui.isArtistDrawerOpen) ui.setIsArtistDrawerOpen(false);
        syncBrowserHistory(targetPath, { replace: targetPage === 'lyrics' && activePage === 'lyrics' });
    }, [activePage, activeRoute]);

    // 首次载入或刷新：规范化根路径或还原深层实体路由
    useEffect(() => {
        const init = initialRouteRef.current;
        if (!init) return;
        if (window.location.pathname === '/' || window.location.pathname === '') {
            syncBrowserHistory('/home', { replace: true });
        } else if (init.type === 'artist' && init.name) {
            useUIStore.getState().openArtistDrawer({ ...init, view: init.view || 'overview' });
        }
    }, []);

    // 同步歌手专区与地址栏 URL (/artist/:name, /artist/:name/songs, /artist/:name/albums)
    useEffect(() => {
        if (isArtistDrawerOpen && activeArtistData?.name) {
            const targetUrl = formatPath({
                type: 'artist',
                name: activeArtistData.name,
                id: activeArtistData.id,
                source: activeArtistData.source,
                view: activeArtistData.view || 'overview',
            });
            syncBrowserHistory(targetUrl);
        } else if (!isArtistDrawerOpen && !isViewingPlaylist && !useUIStore.getState().isArtistDrawerOpen) {
            const currentRoute = parsePathname(window.location.pathname);
            if (currentRoute.type === 'artist') {
                syncBrowserHistory(`/${activePage}`);
            }
        }
    }, [isArtistDrawerOpen, activeArtistData?.name, activeArtistData?.id, activeArtistData?.source, activeArtistData?.view, activePage, isViewingPlaylist]);

    // 当前 URL 是内容页的唯一来源；替换搜索词不增加历史条目。
    useEffect(() => {
        const handleNavigation = (event) => {
            if (!event.detail?.replace && contentScrollRef.current) {
                routeScrollPositionsRef.current[routeEntryRef.current] = contentScrollRef.current.scrollTop;
            }
            routeNavigationModeRef.current = event.detail?.replace ? 'replace' : 'push';
            routeKeyRef.current = window.location.pathname + window.location.search;
            routeEntryRef.current = ensureHistoryScrollEntry();
            const nextRoute = parseAppLocation(window.location);
            const ui = useUIStore.getState();
            useUIStore.setState({ lyricsWorkspaceExitApproved: false });
            if (nextRoute.type !== 'artist' && ui.isArtistDrawerOpen) ui.setIsArtistDrawerOpen(false);
            if (nextRoute.type !== 'playlist' && ui.isViewingPlaylist) ui.closeViewingPlaylist();
            setActiveRoute(nextRoute);
            if (nextRoute.type === 'page') setActivePage(nextRoute.page);
            else if (nextRoute.type === 'explore') setActivePage('discover');
            else if (nextRoute.type === 'top-songs' || nextRoute.type === 'top-artists') setActivePage('stats');
        };
        window.addEventListener('flaretune:navigate', handleNavigation);
        return () => window.removeEventListener('flaretune:navigate', handleNavigation);
    }, []);

    // 响应浏览器原生前进/后退 (popstate)
    useEffect(() => {
        const handlePopState = () => {
            const previousRoute = parsePathname(routeKeyRef.current);
            const nextRoute = parseAppLocation(window.location);
            const ui = useUIStore.getState();
            if (isLyricsWorkspaceRoute(previousRoute) && (!isLyricsWorkspaceRoute(nextRoute) || previousRoute.songId !== nextRoute.songId)) {
                if (ui.lyricsWorkspaceExitApproved) {
                    useUIStore.setState({ lyricsWorkspaceExitApproved: false });
                } else if (ui.lyricsWorkspaceBeforeCloseGuard?.() === false) {
                    restoreSidebarWorkspaceAfterRejectedBack(routeKeyRef.current, routeEntryRef.current);
                    return;
                }
            }
            if (contentScrollRef.current) {
                routeScrollPositionsRef.current[routeEntryRef.current] = contentScrollRef.current.scrollTop;
            }
            routeNavigationModeRef.current = 'pop';
            routeKeyRef.current = window.location.pathname + window.location.search;
            routeEntryRef.current = ensureHistoryScrollEntry();
            const route = nextRoute;
            setActiveRoute(route);
            if (route.type === 'artist' && route.name) {
                if (ui.isViewingPlaylist) ui.closeViewingPlaylist();
                if (ui.isViewingAdmin) ui.setIsViewingAdmin(false);
                const currentData = ui.activeArtistData;
                const isSameArtist = route.id ? currentData?.id === route.id
                    : !currentData?.id && currentData?.source === route.source && currentData?.name?.toLowerCase() === route.name.toLowerCase();
                ui.openArtistDrawer(
                    isSameArtist
                        ? { ...currentData, view: route.view || 'overview' }
                        : { ...route, view: route.view || 'overview' }
                );
            } else if (route.type === 'page') {
                if (ui.isArtistDrawerOpen) ui.setIsArtistDrawerOpen(false);
                if (ui.isViewingPlaylist) ui.closeViewingPlaylist();
                if (ui.isViewingAdmin) ui.setIsViewingAdmin(false);
                setActivePage(route.page);
            } else {
                if (ui.isArtistDrawerOpen) ui.setIsArtistDrawerOpen(false);
                if (route.type !== 'playlist' && ui.isViewingPlaylist) ui.closeViewingPlaylist();
                if (route.type === 'explore') setActivePage('discover');
                else if (route.type === 'top-songs' || route.type === 'top-artists') setActivePage('stats');
            }
        };
        window.addEventListener('popstate', handlePopState);
        return () => window.removeEventListener('popstate', handlePopState);
    }, []);

    useLayoutEffect(() => {
        const container = contentScrollRef.current;
        if (!container) return undefined;
        const key = routeEntryRef.current;
        const top = routeNavigationModeRef.current === 'pop'
            ? routeScrollPositionsRef.current[key] || 0
            : routeNavigationModeRef.current === 'replace' && activeRoute?.page !== 'lyrics' ? container.scrollTop : 0;
        container.scrollTop = top;
        let observer;
        const frame = requestAnimationFrame(() => {
            container.scrollTop = top;
            if (top > container.scrollTop && typeof ResizeObserver !== 'undefined') {
                observer = new ResizeObserver(() => {
                    container.scrollTop = top;
                    if (Math.abs(container.scrollTop - top) < 2) observer.disconnect();
                });
                observer.observe(container.firstElementChild || container);
            }
        });
        return () => { cancelAnimationFrame(frame); observer?.disconnect(); };
    }, [activeRoute]);

    useEffect(() => useUIStore.subscribe((next, previous) => {
        if (!previous.isViewingAdmin && next.isViewingAdmin) {
            adminReturnRef.current = {
                entryId: routeEntryRef.current,
                top: contentScrollRef.current?.scrollTop || 0,
            };
        }
    }), []);

    const restorePageScroll = React.useCallback((nextScrollTop) => {
        const container = contentScrollRef.current;
        if (!container) return undefined;
        container.scrollTop = nextScrollTop;
        let settleFrame = null;
        const restoreFrame = requestAnimationFrame(() => {
            container.scrollTop = nextScrollTop;
            settleFrame = requestAnimationFrame(() => {
                container.scrollTop = nextScrollTop;
            });
        });
        return () => {
            cancelAnimationFrame(restoreFrame);
            if (settleFrame !== null) cancelAnimationFrame(settleFrame);
        };
    }, []);

    const previousAdminOpenRef = useRef(isViewingAdmin);
    useLayoutEffect(() => {
        const wasOpen = previousAdminOpenRef.current;
        previousAdminOpenRef.current = isViewingAdmin;
        if (!wasOpen || isViewingAdmin || adminReturnRef.current.entryId !== routeEntryRef.current) return undefined;
        return restorePageScroll(adminReturnRef.current.top);
    }, [activePage, isViewingAdmin, restorePageScroll]);

    useEffect(() => {
        if (isPlayerContextReady && !hasInitializedPlaylist.current && likedSongs.length > 0) {
            hasInitializedPlaylist.current = true;
            if (playlist.length === 0) {
                initializingFallbackQueue.current = true;
                try { setPlaylist(likedSongs); }
                finally { initializingFallbackQueue.current = false; }
            }
        }
    }, [isPlayerContextReady, likedSongs, playlist.length, setPlaylist]);

    // === 使用提取出来的 Hooks ===
    useEffect(() => {
        let fallbackTimer = null;
        const warmPlayerCode = () => {
            void loadFullScreenPlayer().catch(() => {
                // Idle prefetch is best-effort; React.lazy owns the real load attempt.
            });
        };

        if ('requestIdleCallback' in window) {
            const idleId = window.requestIdleCallback(warmPlayerCode, { timeout: 4000 });
            return () => window.cancelIdleCallback(idleId);
        }

        fallbackTimer = window.setTimeout(warmPlayerCode, 2400);
        return () => window.clearTimeout(fallbackTimer);
    }, []);

    useLyricsFetcher({ enabled: authenticated });

    const handleOpenSearch = React.useCallback(() => {
        const ui = useUIStore.getState();
        if (ui.isFullScreen) closeFullScreenPlayer();
        if (ui.isPlaylistOpen) ui.setIsPlaylistOpen(false);
        if (ui.isBackgroundDrawerOpen) ui.setIsBackgroundDrawerOpen(false);
        if (ui.isAccountPlaylistOpen) ui.setIsAccountPlaylistOpen(false);
        if (ui.isArtistDrawerOpen) ui.setIsArtistDrawerOpen(false);
        if (ui.isViewingPlaylist) ui.closeViewingPlaylist();
        if (ui.isViewingAdmin) ui.setIsViewingAdmin(false);
        handleNavigate('search');
        window.dispatchEvent(new CustomEvent('flaretune:focus-search'));
        requestAnimationFrame(() => {
            window.dispatchEvent(new CustomEvent('flaretune:focus-search'));
        });
    }, [handleNavigate]);

    const { toggleFavorite } = useFavoriteSongAction();

    const handleSeekBy = React.useCallback((deltaSeconds) => {
        const audio = audioRef.current;
        const state = usePlayerStore.getState();
        if (!audio || !state.currentSong) return false;
        const duration = Number.isFinite(audio.duration) && audio.duration > 0
            ? audio.duration
            : (Number.isFinite(state.duration) && state.duration > 0 ? state.duration : Infinity);
        const nextTime = Math.max(0, Math.min(duration, (audio.currentTime || 0) + deltaSeconds));
        audio.currentTime = nextTime;
        state.setProgress(nextTime);
        persistSeekPosition();
        return true;
    }, [persistSeekPosition]);

    const handleToggleLyricsView = React.useCallback(() => {
        const player = usePlayerStore.getState();
        if (!player.currentSong) return;
        const ui = useUIStore.getState();
        ui.setIsFullScreen(!ui.isFullScreen);
    }, []);

    const handleToggleFavoriteShortcut = React.useCallback(() => {
        const song = usePlayerStore.getState().currentSong;
        if (!song || !canReferenceAccountSong(song)) return;
        void toggleFavorite(song);
    }, [toggleFavorite]);

    useGlobalKeyboardShortcuts({ 
        togglePlay, 
        isPlaying, 
        playPrev, 
        playNext, 
        seekBy: handleSeekBy,
        volume: playbackVolume.volume,
        setVolume: playbackVolume.setVolume,
        showToast,
        onOpenSearch: handleOpenSearch,
        onToggleLyrics: handleToggleLyricsView,
        onToggleFavorite: handleToggleFavoriteShortcut,
    });

    useMediaSession({ 
        currentSong, 
        isPlaying, 
        togglePlay, 
        playPrev, 
        playNext, 
        playlist 
    });

    useWakeLock({ isFullScreen });

    useLayoutEffect(() => {
        setFullscreenRootScrollLock(document.documentElement, isFullScreen);
        return () => {
            clearFullscreenRootScrollLock(document.documentElement);
        };
    }, [isFullScreen]);

    // === 返回键拦截：关闭当前覆盖层而非退出网页 ===
    const prevAnyOpen = useRef(false);
    const secondaryModalOpen = Boolean(quickSongEditId) || isPlaylistOpen
        || isBackgroundDrawerOpen || isAccountPlaylistOpen || isAddToPlaylistOpen;
    const modalOpen = isFullScreen || secondaryModalOpen;
    const anyOpen = modalOpen || isViewingPlaylist || isViewingAdmin;
    const needsMusicBootstrap = musicOverviewNeedsBootstrap({ activePage, activeRoute, isViewingAdmin, isArtistDrawerOpen });
    const hasMusicData = myPlaylists.length > 0;

    useEffect(() => {
        if (anyOpen && !prevAnyOpen.current) {
            window.history.pushState({ hermes_overlay: true }, '', window.location.href);
        }
        prevAnyOpen.current = anyOpen;
    }, [anyOpen]);

    useEffect(() => {
        const handlePopState = () => {
            const state = useUIStore.getState();
            if (!closeTopOverlay(state)) {
                window.history.pushState({ hermes_overlay: true }, '', window.location.href);
            }
        };
        window.addEventListener('popstate', handlePopState);
        return () => window.removeEventListener('popstate', handlePopState);
    }, []);

    // === 播放控制 ===
    useEffect(() => { if (audioRef.current) audioRef.current.volume = volume; }, [volume]);
    useEffect(() => {
        const audio = audioRef.current;
        const controller = loudnessControllerRef.current;
        if (!audio || !controller) return undefined;
        controller.sync({ audio, song: currentSong, enabled: true, speakerOutputEnabled });
        const handlePlayResume = () => {
            controller.sync({ audio, song: currentSong, enabled: true, speakerOutputEnabled });
            controller.resumeIfNeeded();
        };
        audio.addEventListener('play', handlePlayResume);
        audio.addEventListener('playing', handlePlayResume);
        return () => {
            audio.removeEventListener('play', handlePlayResume);
            audio.removeEventListener('playing', handlePlayResume);
        };
    }, [currentSong, speakerOutputEnabled]);
    useEffect(() => () => loudnessControllerRef.current?.dispose(), []);

    usePlaybackPresentation(currentSong, isPlaying);

    const rootStyle = {
        ...getShellThemeStyle(activeShellTheme, isDarkMode),
        '--cover-accent': coverAccent,
        '--card-glass-blur': `${cardBlur}px`,
        '--card-glass-saturate': `${cardSaturate}%`,
        '--card-glass-opacity': `${cardOpacity}%`,
        overscrollBehavior: 'none',
    };

    return (
        <div 
            className="music-shell flex h-screen w-full flex-col overflow-hidden select-none"
            data-shell-theme="fluid"
            data-motion-phase={visualMotionPhase}
            data-motion-profile={motionProfile}
            data-has-wallpaper={hasWallpaper ? 'true' : 'false'}
            style={rootStyle}
        >
            {/* 网格点阵背景层 */}
            <ShellEnvironment />

            <div className="relative z-10 flex h-full flex-col">
            <div className="app-workspace relative flex min-h-0 flex-1" aria-hidden={modalOpen ? true : undefined} inert={modalOpen ? '' : undefined}>
                <AppSidebar activePage={activePage} activeRoute={activeRoute} onNavigate={handleNavigate} />
                <main className="app-main flex-1 min-h-0 flex flex-col relative overflow-hidden">
                    {needsMusicBootstrap && loadError && !hasMusicData ? (
                        <div className="h-full flex items-center justify-center px-6 pt-[var(--header-height,62px)]" role="alert">
                            <div className="state-panel state-panel--error max-w-md px-8 py-7 text-center">
                                <h2 className="mb-2 text-lg font-semibold">{t("音乐库暂时不可用")}</h2>
                                <p className="state-panel__copy mb-5 text-sm">{t(loadError)}</p>
                                <button type="button" onClick={retryMusicData} className="primary-button px-5 py-2 text-sm font-semibold">{t("重新加载")}</button>
                            </div>
                        </div>
                    ) : needsMusicBootstrap && isLoading && !hasMusicData ? (
                        <div className="h-full flex items-center justify-center px-6 pt-[var(--header-height,62px)]" role="status" aria-label={t("正在加载音乐库")}>
                            <div className="state-panel state-panel--loading w-full max-w-sm px-8 py-7">
                                <p className="state-panel__copy text-sm">{t("正在加载音乐库")}</p>
                                <div className="state-skeleton mt-5" aria-hidden="true"><i></i><i></i><i></i></div>
                            </div>
                        </div>
                    ) : <>
                        {needsMusicBootstrap && hasMusicData && (loadError || isLoading) && <div role={loadError ? 'alert' : 'status'} className="mx-6 mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--line)] bg-[var(--surface)] px-4 py-3 text-sm">
                            <p>{t(loadError || '正在加载音乐库')}</p>
                            {loadError && <button type="button" onClick={retryMusicData} className="secondary-button px-4 py-2 text-xs font-semibold">{t('重新加载')}</button>}
                        </div>}
                        <div className="min-h-0 flex-1">
                        <MainContent
                            myPlaylists={myPlaylists}
                            likedSongs={likedSongs}
                            songsMap={songsMap}
                            activeShellTheme={activeShellTheme}
                            activePage={activePage}
                            activeRoute={activeRoute}
                            onNavigate={handleNavigate}
                            toggleTheme={toggleTheme}
                            themePreference={themePreference}
                            selectTheme={selectTheme}
                            scrollContainerRef={contentScrollRef}
                        />
                        </div>
                    </>}
                </main>
            </div>
            <div
                className="app-player-surface"
                role={isFullScreen ? 'dialog' : undefined}
                aria-modal={isFullScreen ? true : undefined}
                aria-label={isFullScreen ? t("全屏播放器") : undefined}
                inert={secondaryModalOpen ? '' : undefined}
            >
                {playbackSessionReady && <PlayerBar motionProfile={motionProfile} activePage={activePage} activeRoute={activeRoute} />}
                {playbackSessionReady && isFullScreen && <FullscreenPlayerSurface loader={loadFullScreenPlayer} motionProfile={motionProfile} onClose={closeFullScreenPlayer} />}
            </div>
            <DrawerErrorBoundary title={t("播放列表")} isOpen={isPlaylistOpen} isFullScreen={isFullScreen} panelClassName="sm:w-[380px]" onClose={() => useUIStore.getState().setIsPlaylistOpen(false)}>
              <Suspense fallback={<DrawerFallbackSurface title={t('播放列表')} isOpen={isPlaylistOpen} isFullScreen={isFullScreen} onClose={() => useUIStore.getState().setIsPlaylistOpen(false)} />}>
                   {hasOpenedPlaylistDrawer && <PlaylistDrawer motionProfile={motionProfile} />}
              </Suspense>
            </DrawerErrorBoundary>
            <DrawerErrorBoundary title={t("背景设置")} isOpen={isBackgroundDrawerOpen} isFullScreen={isFullScreen} panelClassName="sm:w-[480px]" onClose={() => useUIStore.getState().setIsBackgroundDrawerOpen(false)}>
              <Suspense fallback={<DrawerFallbackSurface title={t('背景设置')} isOpen={isBackgroundDrawerOpen} isFullScreen={isFullScreen} panelClassName="sm:w-[480px]" onClose={() => useUIStore.getState().setIsBackgroundDrawerOpen(false)} />}>
                   {authenticated && hasOpenedBackgroundDrawer && <BackgroundDrawer />}
              </Suspense>
            </DrawerErrorBoundary>
             <DrawerErrorBoundary title={t("个人歌单")} isOpen={isAccountPlaylistOpen} isFullScreen={isFullScreen} panelClassName="sm:w-[440px]" onClose={() => useUIStore.getState().setIsAccountPlaylistOpen(false)}>
               <Suspense fallback={<DrawerFallbackSurface title={t('个人歌单')} isOpen={isAccountPlaylistOpen} isFullScreen={isFullScreen} panelClassName="sm:w-[440px]" onClose={() => useUIStore.getState().setIsAccountPlaylistOpen(false)} />}>
                    {authenticated && hasOpenedAccountPlaylistDrawer && <AccountPlaylistDrawer />}
               </Suspense>
             </DrawerErrorBoundary>
            {authenticated && <AddToPlaylistModal />}
            {authenticated && quickSongEditId && <QuickSongEditDialog
                songId={quickSongEditId}
                onClose={() => useUIStore.getState().closeQuickSongEdit()}
                onSaved={(song) => {
                    const patch = { title: song.title, artist: song.artist, album: song.album, language: song.language, cover_url: song.cover_url };
                    usePlayerStore.getState().patchSongMetadata(song.id, patch);
                    patchMusicSong(song.id, patch);
                    useUIStore.setState((state) => ({ playlistSongs: state.playlistSongs.map((item) => item.id === song.id ? { ...item, ...patch } : item) }));
                    accountPlaylistsStore.setState((state) => ({
                        details: Object.fromEntries(Object.entries(state.details).map(([id, detail]) => [id, {
                            ...detail,
                            songs: Array.isArray(detail.songs) ? detail.songs.map((item) => item.id === song.id ? { ...item, ...patch } : item) : detail.songs,
                        }])),
                    }));
                    window.dispatchEvent(new CustomEvent('flaretune:catalog-song-updated', { detail: { id: song.id, ...patch } }));
                    showToast(t("歌曲信息已更新"));
                }}
            />}
            <audio
                ref={audioRef}
                preload="metadata"
                controlsList="nodownload"
                onContextMenu={(e) => e.preventDefault()}
                {...audioHandlers}
                crossOrigin="anonymous"
                src={playbackSessionReady ? (currentSong?.audio_url || undefined) : undefined}
            />
            <div role="status" aria-live="polite" className={`fixed top-20 left-1/2 transform -translate-x-1/2 z-[9999] transition-all duration-300 ${toastMessage ? 'opacity-100 translate-y-0' : 'opacity-0 -translate-y-3 pointer-events-none'}`}>
                <div className="theme-toast flex items-center gap-3 px-6 py-3">
                    <span>{toastMessage || lastToastRef.current}</span>
                </div>
            </div>
            </div>
        </div>
    );
}
