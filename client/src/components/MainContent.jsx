import { t } from '../i18n/index.js';
import React, { useRef, useState, useEffect } from 'react';
import { usePlayerStore } from '../store/usePlayerStore';
import { useUIStore, showToast } from '../store/useUIStore';
import { hydrateSong } from '../utils';
import { useShallow } from 'zustand/react/shallow';
import {
    createLatestRequestGuard,
} from '../utils/expiringAsyncCache';
import { isAccountPlaylistStaleError, refreshAccountBrowsing, useAccountPlaylists } from '../accountPlaylists.js';
import { resolveVisibleShelfPlaylists } from '../accountPlaylistOrdering.js';
import { createMemberPlaylistInfo, invalidateLibraryPayloadCache, loadPlaylistPayload } from '../services/playlistPayloadLoader.js';
import { CATALOG_REVISION_EVENT } from '../services/accountBrowseSync.js';
import { useRandomSongs } from '../hooks/useRandomSongs';
import SearchView from './SearchView.jsx';
import { createSearchPageCache } from '../utils/searchPageCache.js';
import { getPlaylistCoverUrls, PLAYLIST_COVER_FALLBACK } from './PlaylistCover.jsx';
import PlaylistDetailView from './PlaylistDetailView.jsx';
import AllPlaylistsView from './AllPlaylistsView.jsx';
import HomeOverview from './HomeOverview.jsx';
import RetainedPage from './RetainedPage.jsx';
import PlayHistoryView from './PlayHistoryView.jsx';
import ListeningStatsView from './ListeningStatsView.jsx';
import DiscoverView from './DiscoverView.jsx';
import SettingsView from './SettingsView.jsx';
const AdminSongCreatePage = React.lazy(() => import('./AdminSongCreatePage.jsx'));
const NativeLyricsWorkspace = React.lazy(() => import('./NativeLyricsWorkspace.jsx'));
import ArtistDetailView from './ArtistDetailView.jsx';
import AlbumDetailView from './AlbumDetailView.jsx';
import CatalogBrowserView from './CatalogBrowserView.jsx';
import { formatPath, returnToOriginRoute, returnToParentRoute, syncBrowserHistory } from '../utils/navigation.js';
import { openPinnedEntry } from '../utils/pinnedNavigation.js';
import { useFavoriteSongAction } from '../hooks/useFavoriteSongAction.js';
import { insertNextWithFeedback } from '../services/playerActions.js';
import { usePlayStatsStore } from '../store/usePlayStatsStore.js';
import { deriveTopArtists } from '../utils/topArtists.js';
import { createDailyRecommendationPlaylist } from '../services/dailyRecommendations.js';
import { usePluginContribution } from '../plugins/contributions.js';
import { usePluginAvailable } from '../hooks/usePluginAvailable.js';

const inactiveQueueControls = Object.freeze({ available: false, actions: Object.freeze({}) });

const AdminView = React.lazy(() => import('./AdminView.jsx'));

export default function MainContent({ myPlaylists, likedSongs, songsMap, activePage, activeRoute, onNavigate, toggleTheme, themePreference, selectTheme, scrollContainerRef }) {
    const assistantAvailable = usePluginAvailable('assistant');
    const accountPlaylists = useAccountPlaylists((state) => state.playlists);
    const accountDetails = useAccountPlaylists((state) => state.details);
    const accountShelf = useAccountPlaylists((state) => state.shelf);
    const accountStatus = useAccountPlaylists((state) => state.status);
    const accountError = useAccountPlaylists((state) => state.error);
    const {
        favoritePlaylist,
        favoriteDetail,
        favoriteSongIds: likedSongIdSet,
        toggleFavorite: toggleLikedWithFeedback,
    } = useFavoriteSongAction();
    const { currentSong, isPlaying, playSong, playlist } = usePlayerStore(useShallow((state) => ({
        currentSong: state.currentSong,
        isPlaying: state.isPlaying,
        playSong: state.playSong,
        playlist: state.playlist,
    })));
    const randomRoam = usePluginContribution('roam', 'queue-controls', inactiveQueueControls);
    const viewingPlaylist = useUIStore(s => s.viewingPlaylistData);

    const playlistSongs = useUIStore(s => s.playlistSongs);
    const playlistInfo = useUIStore(s => s.playlistInfo);
    const isViewingPlaylist = useUIStore(s => s.isViewingPlaylist);
    const setViewingPlaylist = useUIStore(s => s.setViewingPlaylist);
    const closeViewingPlaylist = useUIStore(s => s.closeViewingPlaylist);
    const isViewingAdmin = useUIStore(s => s.isViewingAdmin);
    const setIsViewingAdmin = useUIStore(s => s.setIsViewingAdmin);
    const isArtistDrawerOpen = useUIStore(s => s.isArtistDrawerOpen);
    const setIsArtistDrawerOpen = useUIStore(s => s.setIsArtistDrawerOpen);
    const activeArtistData = useUIStore(s => s.activeArtistData);
    const setIsAccountPlaylistOpen = useUIStore(s => s.setIsAccountPlaylistOpen);
    const openAddToPlaylist = useUIStore((s) => s.openAddToPlaylist);
    const authUser = useUIStore((state) => state.authSession.user || null);
    const isAuthenticated = useUIStore((state) => Boolean(state.authSession.authenticated));
    const topSongs = usePlayStatsStore((state) => state.listeningPreview);
    const resolvedTopSongs = React.useMemo(() => (topSongs || []).map((song) => {
        const mapped = songsMap instanceof Map
            ? songsMap.get(String(song.id)) || songsMap.get(Number(song.id)) || {}
            : songsMap?.[song.id] || {};
        return hydrateSong({ ...mapped, ...song, play_count: song.play_count || mapped.play_count || 0 });
    }).filter((song) => song?.title), [songsMap, topSongs]);
    const topArtists = React.useMemo(() => deriveTopArtists(resolvedTopSongs), [resolvedTopSongs]);
    const backToContent = React.useCallback((fallback = '/home') => {
        returnToOriginRoute(fallback);
    }, []);
    const backToAlbumOrigin = React.useCallback(() => {
        if (returnToOriginRoute('/library') === 'replace') onNavigate?.('library');
    }, [onNavigate]);
    const shelfPlaylists = React.useMemo(() => resolveVisibleShelfPlaylists({
        memberPlaylists: accountPlaylists,
        shelf: accountShelf,
        authenticated: true,
    }), [accountPlaylists, accountShelf]);
    const retryAccountPlaylists = React.useCallback(() => {
        void refreshAccountBrowsing({ playlistId: useUIStore.getState().viewingPlaylistData?.id }).catch((error) => {
            if (!isAccountPlaylistStaleError(error)) console.warn('账号歌单重试失败:', error);
        });
    }, []);
    const {
        songs: randomSongs,
        isLoading: isRandomLoading,
        isRefreshing: isRandomRefreshing,
        isCoolingDown: isRandomCoolingDown,
        error: randomError,
        refresh: refreshRandomSongs,
    } = useRandomSongs(isAuthenticated, {
        accountId: authUser?.accountId,
        active: activePage === 'home' || activeRoute?.id === 'daily-recommend',
    });
    const handleRefreshRandomSongs = React.useCallback(async () => {
        const result = await refreshRandomSongs();
        if (!result?.ok && result?.message) showToast(t(result.message));
    }, [refreshRandomSongs]);
    const handleRefreshDailyRecommendInDetail = React.useCallback(async () => {
        const result = await refreshRandomSongs();
        if (result?.ok) {
            showToast(t("已更新今日推荐歌曲"));
        } else if (!result?.ok && result?.message) {
            showToast(t(result.message));
        }
    }, [refreshRandomSongs]);
    const handleStartRandomRoam = React.useCallback(() => {
        if (!randomRoam.available) return;
        randomRoam.actions.toggleFromCatalog?.({ songs: randomSongs });
    }, [randomRoam, randomSongs]);

    const requestGuardRef = useRef(null);
    if (!requestGuardRef.current) requestGuardRef.current = createLatestRequestGuard();
    const manualLibraryRequestRef = useRef(null);
    const pendingLibraryRefreshRef = useRef(null);

    const readLibraryPage = React.useCallback(async (activePlaylist, options, append = false) => {
        const guard = requestGuardRef.current;
        const request = guard.next();
        manualLibraryRequestRef.current = request;
        const isCurrent = () => guard.isCurrent(request) && useUIStore.getState().viewingPlaylistData === activePlaylist;
        try {
            const payload = await loadPlaylistPayload({ ...activePlaylist, ...options }, authUser, { revalidate: true });
            if (!isCurrent()) return;
            const { playlistSongs, playlistInfo } = useUIStore.getState();
            let nextSongs = payload.songs;
            if (append) {
                const seen = new Set(playlistSongs.map(s => String(s.id)));
                const extra = payload.songs.filter(s => { if (seen.has(String(s.id))) return false; seen.add(String(s.id)); return true; });
                nextSongs = [...playlistSongs, ...extra];
            }
            setViewingPlaylist(payload.playlist, nextSongs, payload.info || playlistInfo);
            return true;
        } catch (error) {
            if (!isCurrent()) return undefined;
            console.error(append ? '加载更多失败:' : '切换排序失败:', error);
            if (!append) showToast(t("切换排序失败，请稍后重试"));
            return false;
        } finally {
            if (manualLibraryRequestRef.current === request) {
                manualLibraryRequestRef.current = null;
                pendingLibraryRefreshRef.current?.();
            }
        }
    }, [authUser, setViewingPlaylist]);

    const handleLoadMoreLibrarySongs = React.useCallback(() => {
        const activePlaylist = useUIStore.getState().viewingPlaylistData;
        const pagination = activePlaylist?.pagination;
        if (!pagination || !pagination.hasMore) return;
        const manualRequest = manualLibraryRequestRef.current;
        if (manualRequest !== null && requestGuardRef.current.isCurrent(manualRequest)) return;
        return readLibraryPage(activePlaylist, {
            langKey: pagination.langKey || activePlaylist.langKey || activePlaylist.id.replace('lang-', ''),
            sort: pagination.sort || 'desc',
            page: (pagination.page || 1) + 1,
            cursor: pagination.nextCursor,
            limit: pagination.pageSize || 30,
        }, true);
    }, [readLibraryPage]);

    const handleChangeLibrarySort = React.useCallback((newSort) => {
        const activePlaylist = useUIStore.getState().viewingPlaylistData;
        if (!activePlaylist) return;
        return readLibraryPage(activePlaylist, {
            langKey: activePlaylist.langKey || activePlaylist.id.replace('lang-', ''),
            sort: newSort,
            page: 1,
            cursor: null,
            limit: 30,
        });
    }, [readLibraryPage]);
    const [leaving, setLeaving] = useState(false);
    const [playlistLoadState, setPlaylistLoadState] = useState({ status: 'idle', playlist: null, error: null });

    const ambientCoverUrl = React.useMemo(() => {
        if (!viewingPlaylist) return null;
        const cover = getPlaylistCoverUrls(viewingPlaylist, songsMap)[0];
        return cover === PLAYLIST_COVER_FALLBACK ? null : cover;
    }, [viewingPlaylist, songsMap]);
    const isHomeConcealed = isViewingPlaylist || ['skeleton', 'error'].includes(playlistLoadState.status);
    const invalidViewingSongCount = Number(viewingPlaylist?.invalidSongCount) || 0;
    const containerRef = scrollContainerRef;
    const homeScrollPosRef = useRef(0);
    const originPlaylistIdRef = useRef(null);
    const originPageRef = useRef(activeRoute?.id === 'daily-recommend' ? 'home' : (activePage || 'home'));
    const detailHeadingRef = useRef(null);
    const skeletonTimerRef = useRef(null);
    const viewerKey = authUser?.accountId || '';
    const isIngestActive = activePage === 'settings' && activeRoute?.section === 'admin-add-song'
        && authUser?.role === 'admin';
    const sessionToken = useUIStore((state) => state.authSession.csrfToken);
    const searchCache = React.useMemo(() => createSearchPageCache(), [viewerKey, sessionToken]);
    useEffect(() => {
        const update = (event) => {
            if (event.detail?.id) searchCache.updateSong(event.detail);
            else searchCache.clear();
        };
        window.addEventListener('flaretune:catalog-song-updated', update);
        return () => window.removeEventListener('flaretune:catalog-song-updated', update);
    }, [searchCache]);
    const previousViewerKeyRef = useRef(viewerKey);

    useEffect(() => {
        const refreshCategory = (event) => {
            if (event.type === CATALOG_REVISION_EVENT && (event.detail?.subject !== viewerKey || !event.detail.changed)) return;
            if (event.type === CATALOG_REVISION_EVENT) searchCache.clear();
            invalidateLibraryPayloadCache();
            const { viewingPlaylistData: initial, isViewingPlaylist: viewing } = useUIStore.getState();
            if (!viewing || initial?.type !== 'library') return;
            const reconcile = () => {
                const category = useUIStore.getState().viewingPlaylistData;
                const guard = requestGuardRef.current;
                if (manualLibraryRequestRef.current !== null && guard.isCurrent(manualLibraryRequestRef.current)) return;
                // A refreshed first page cannot safely replace part of an already expanded cursor range.
                if (category?.id !== initial.id || (category.pagination?.page ?? 1) > 1) {
                    pendingLibraryRefreshRef.current = null;
                    return;
                }
                const request = guard.next();
                void loadPlaylistPayload({ ...category, page: 1, cursor: null }, authUser, { revalidate: true })
                    .then(payload => {
                        if (guard.isCurrent(request) && useUIStore.getState().viewingPlaylistData === category) {
                            setViewingPlaylist(payload.playlist, payload.songs, payload.info);
                        }
                    }).catch(() => {}).finally(() => {
                        if (guard.isCurrent(request) && pendingLibraryRefreshRef.current === reconcile) {
                            pendingLibraryRefreshRef.current = null;
                        }
                    });
            };
            pendingLibraryRefreshRef.current = reconcile;
            reconcile();
        };
        window.addEventListener(CATALOG_REVISION_EVENT, refreshCategory);
        window.addEventListener('flaretune:catalog-song-updated', refreshCategory);
        return () => {
            pendingLibraryRefreshRef.current = null;
            window.removeEventListener(CATALOG_REVISION_EVENT, refreshCategory);
            window.removeEventListener('flaretune:catalog-song-updated', refreshCategory);
        };
    }, [authUser, setViewingPlaylist, viewerKey, searchCache]);

    useEffect(() => {
        if (!isViewingPlaylist && activePage) {
            originPageRef.current = activePage;
        }
    }, [activePage, isViewingPlaylist]);


    useEffect(() => {
        if (previousViewerKeyRef.current === viewerKey) return;
        previousViewerKeyRef.current = viewerKey;
        const requestToken = requestGuardRef.current.next();
        const playlist = useUIStore.getState().viewingPlaylistData || playlistLoadState.playlist;
        if (!playlist || playlist.preloadedSongs || playlist.songs) return;

        clearSkeletonTimer();
        closeViewingPlaylist();
        if (playlist.source === 'member') {
            setPlaylistLoadState({ status: 'idle', playlist: null, error: null });
            return;
        }
        setPlaylistLoadState({ status: 'skeleton', playlist, error: null });
        const applyIdentityPayload = (payload) => {
            if (!requestGuardRef.current.isCurrent(requestToken)) return;
            const activePlaylist = useUIStore.getState().viewingPlaylistData;
            if (activePlaylist && activePlaylist.id !== playlist.id) return;
            setViewingPlaylist(payload.playlist || activePlaylist || playlist, payload.songs, payload.info);
            setPlaylistLoadState({ status: 'idle', playlist: null, error: null });
        };
        loadPlaylistPayload(playlist, authUser, {
            revalidate: true,
        })
            .then(applyIdentityPayload)
            .catch((error) => {
                if (!requestGuardRef.current.isCurrent(requestToken)) return;
                console.error('登录状态变化后刷新歌单失败:', error);
                closeViewingPlaylist();
                setPlaylistLoadState({ status: 'error', playlist, error });
            });
    }, [authUser, closeViewingPlaylist, playlistLoadState.playlist, setViewingPlaylist, viewerKey]);

    useEffect(() => {
        if (viewingPlaylist?.source !== 'member') return;
        const detail = accountDetails[viewingPlaylist.id];
        if (!detail) return;
        setViewingPlaylist(
            { ...viewingPlaylist, ...detail, source: 'member' },
            (detail.songs || []).map((song) => hydrateSong(song)).filter(Boolean),
            createMemberPlaylistInfo(detail, authUser),
        );
    }, [accountDetails, authUser, setViewingPlaylist, viewingPlaylist?.id, viewingPlaylist?.source]);

    useEffect(() => {
        if (!isAuthenticated || accountStatus !== 'ready' || viewingPlaylist?.source !== 'member') return;
        if (accountPlaylists.some((playlist) => playlist.id === viewingPlaylist.id)) return;
        requestGuardRef.current.cancel();
        clearSkeletonTimer();
        closeViewingPlaylist();
        setPlaylistLoadState({ status: 'idle', playlist: null, error: null });
        showToast(t("当前个人歌单已被删除"));
    }, [accountPlaylists, accountStatus, closeViewingPlaylist, isAuthenticated, viewingPlaylist?.id, viewingPlaylist?.source]);

    const clearSkeletonTimer = () => {
        if (skeletonTimerRef.current !== null) {
            clearTimeout(skeletonTimerRef.current);
            skeletonTimerRef.current = null;
        }
    };

    const restoreHomePositionAndFocus = () => {
        requestAnimationFrame(() => {
            if (containerRef.current) containerRef.current.scrollTop = homeScrollPosRef.current;
            const originId = originPlaylistIdRef.current;
            requestAnimationFrame(() => {
                const origin = [...(containerRef.current?.querySelectorAll('[data-playlist-id]') || [])]
                    .find((element) => element.dataset.playlistId === originId);
                origin?.focus({ preventScroll: true });
            });
        });
    };

    const closePlaylist = () => {
        requestGuardRef.current.cancel();
        clearSkeletonTimer();
        if (!isViewingPlaylist) {
            setPlaylistLoadState({ status: 'idle', playlist: null, error: null });
            restoreHomePositionAndFocus();
            return;
        }

        setLeaving(true);
        if (activeRoute?.type === 'playlist') {
            const fallbackRoute = originPageRef.current === 'library'
                ? '/library'
                : originPageRef.current === 'search'
                    ? '/search'
                    : originPageRef.current === 'discover'
                        ? '/discover'
                        : '/home';
            backToContent(fallbackRoute);
        }
        setTimeout(() => {
            closeViewingPlaylist();
            setLeaving(false);
            restoreHomePositionAndFocus();
        }, 250);
    };

    const openPlaylist = async (playlist, event = null) => {
        if (!playlist) return;
        if (playlistLoadState.playlist?.id === playlist.id && ['opening', 'skeleton'].includes(playlistLoadState.status)) return;
        if (playlist.id === 'daily-recommend') {
            originPageRef.current = 'home';
        } else if (activePage) {
            originPageRef.current = activePage;
        }
        syncBrowserHistory(formatPath({ type: 'playlist', id: playlist.id }));
        if (!isViewingPlaylist && containerRef.current) {
            homeScrollPosRef.current = containerRef.current.scrollTop;
        }
        if (event?.currentTarget?.dataset?.playlistId) {
            originPlaylistIdRef.current = event.currentTarget.dataset.playlistId;
        }

        const requestToken = requestGuardRef.current.next();
        clearSkeletonTimer();
        setPlaylistLoadState({ status: 'opening', playlist, error: null });
        skeletonTimerRef.current = setTimeout(() => {
            if (requestGuardRef.current.isCurrent(requestToken)) {
                setPlaylistLoadState({ status: 'skeleton', playlist, error: null });
            }
        }, 100);

        try {
            const applyRefreshedPayload = (freshPayload) => {
                if (!requestGuardRef.current.isCurrent(requestToken)) return;
                const activePlaylist = useUIStore.getState().viewingPlaylistData;
                if (activePlaylist?.id !== playlist.id) return;
                setViewingPlaylist(activePlaylist, freshPayload.songs, freshPayload.info);
            };
            const payload = await loadPlaylistPayload(playlist, authUser, {
                revalidate: true,
                staleWhileRevalidate: true,
                onRefresh: applyRefreshedPayload,
            });
            if (!requestGuardRef.current.isCurrent(requestToken)) return;
            clearSkeletonTimer();
            const resolvedPlaylist = payload.playlist || playlist;
            setViewingPlaylist(resolvedPlaylist, payload.songs, payload.info);
            setPlaylistLoadState({ status: 'idle', playlist: null, error: null });
            if (containerRef.current) containerRef.current.scrollTop = 0;
        } catch (error) {
            if (!requestGuardRef.current.isCurrent(requestToken)) return;
            clearSkeletonTimer();
            console.error('加载歌单失败:', error);
            setPlaylistLoadState({ status: 'error', playlist, error });
        }
    };

    React.useEffect(() => {
        if (activeRoute?.type !== 'playlist' || !activeRoute.id) return;
        if (activeRoute.id === 'daily-recommend') {
            requestGuardRef.current.cancel();
            clearSkeletonTimer();
            setViewingPlaylist(createDailyRecommendationPlaylist(randomSongs), randomSongs, null);
            setPlaylistLoadState({ status: 'idle', playlist: null, error: null });
            return;
        }
        const memberPlaylist = accountPlaylists.find((item) => String(item.id) === activeRoute.id);
        if (activeRoute.id.startsWith('fav_') && !memberPlaylist) return;
        if (viewingPlaylist?.id === activeRoute.id && isViewingPlaylist) return;
        if (playlistLoadState.playlist?.id === activeRoute.id && ['opening', 'skeleton'].includes(playlistLoadState.status)) return;
        const playlist = memberPlaylist ? { ...memberPlaylist, source: 'member' }
            : shelfPlaylists.find((entry) => String(entry.id) === activeRoute.id)
            || (String(favoritePlaylist?.id) === activeRoute.id ? { ...favoritePlaylist, source: 'member' } : null);
        if (playlist) void openPlaylist(playlist);
    }, [activeRoute?.type, activeRoute?.id, shelfPlaylists, accountPlaylists, favoritePlaylist, randomSongs]);

    React.useEffect(() => () => {
        requestGuardRef.current.cancel();
        clearSkeletonTimer();
    }, []);

    React.useEffect(() => {
        if (isViewingPlaylist || ['skeleton', 'error'].includes(playlistLoadState.status)) {
            const frame = requestAnimationFrame(() => detailHeadingRef.current?.focus({ preventScroll: true }));
            return () => cancelAnimationFrame(frame);
        }
        return undefined;
    }, [isViewingPlaylist, playlistLoadState.status]);

    const isViewingMemberPlaylist = viewingPlaylist?.source === 'member';

    const renderHome = () => (
        <HomeOverview
            active={isHomeActive}
            playlists={shelfPlaylists}
            accountPlaylists={accountPlaylists}
            songsMap={songsMap}
            favoritePlaylist={favoritePlaylist}
            favoriteDetail={favoriteDetail}
            likedSongs={likedSongs}
            randomSongs={randomSongs}
            recommendationLoading={isRandomLoading}
            recommendationRefreshing={isRandomRefreshing}
            recommendationCoolingDown={isRandomCoolingDown}
            recommendationError={randomError}
            onRetryRecommendations={handleRefreshRandomSongs}
            resolvedTopSongs={resolvedTopSongs}
            currentSong={currentSong}
            isPlaying={isPlaying}
            playSong={playSong}
            openPlaylist={openPlaylist}
            onOpenHistory={() => syncBrowserHistory('/history')}
            onOpenStats={() => syncBrowserHistory('/stats')}
            onOpenQueue={() => useUIStore.getState().setIsPlaylistOpen(true)}
            onOpenAllSongs={() => syncBrowserHistory('/discover/songs')}
            onOpenArtist={(artist) => useUIStore.getState().openArtistDrawer(artist)}
            likedSongIdSet={likedSongIdSet}
            toggleLikedWithFeedback={toggleLikedWithFeedback}
            insertNextWithFeedback={insertNextWithFeedback}
            openAddToPlaylist={openAddToPlaylist}
            accountStatus={accountStatus}
            accountError={accountError}
            onRetryAccount={retryAccountPlaylists}
        />
    );


    const renderLibrary = () => (
        <div className="app-page library-page">
            <AllPlaylistsView key={viewerKey}
                playlists={shelfPlaylists}
                songsMap={songsMap}
                loadState={playlistLoadState}
                accountStatus={accountStatus}
                accountError={accountError}
                onRetryAccount={retryAccountPlaylists}
                onOpen={openPlaylist}
                onOpenPinned={item => openPinnedEntry(item, {
                    openArtistDrawer: artist => useUIStore.getState().openArtistDrawer(artist),
                    syncBrowserHistory,
                })}
                onBack={() => onNavigate('home')}
                onManageShelf={() => setIsAccountPlaylistOpen(true)}
                isAuthenticated
                standalone
                session={useUIStore.getState().authSession}
            />
        </div>
    );

    const isAssistantActive = activeRoute?.pluginId === 'assistant' && ['conversation', 'memory'].includes(activeRoute.pluginPage) && !isViewingAdmin;
    const isLyricsCurrentActive = activePage === 'lyrics'
        && activeRoute?.section === 'current'
        && !isViewingPlaylist && !isArtistDrawerOpen && !isViewingAdmin;
    const isLyricsCandidatesActive = activePage === 'lyrics'
        && activeRoute?.section === 'candidates'
        && !isViewingPlaylist && !isArtistDrawerOpen && !isViewingAdmin;
    const isHomeActive = activePage === 'home' && (!activeRoute || activeRoute.type === 'page')
        && !isArtistDrawerOpen && !isViewingAdmin;

    return (
        <div className={`collection-scroll h-full w-full ${isAssistantActive || isLyricsCurrentActive || isLyricsCandidatesActive ? 'overflow-hidden' : 'overflow-y-auto'} custom-scrollbar`} ref={containerRef}>
            <div
                className="collection-page app-content-canvas"
                data-artist-view={Boolean(isArtistDrawerOpen && activeArtistData)}
                data-assistant-view={isAssistantActive}
                data-lyrics-current-view={isLyricsCurrentActive}
                data-lyrics-candidates-view={isLyricsCandidatesActive}
            >
            <RetainedPage key={`home:${viewerKey}:${sessionToken}`} active={isHomeActive}>
                {renderHome()}
            </RetainedPage>
            {authUser?.role === 'admin' && <RetainedPage key={`ingest:${viewerKey}:${sessionToken}`} active={isIngestActive}>
                <div className="app-page">
                    <React.Suspense fallback={<p role="status">{t("正在打开歌曲入库…")}</p>}>
                        <AdminSongCreatePage onBack={() => returnToParentRoute(formatPath({ type: 'page', page: 'settings', section: 'admin-catalog' }))} />
                    </React.Suspense>
                </div>
            </RetainedPage>}
            <PlaylistDetailView
                isViewingPlaylist={isViewingPlaylist && activeRoute?.type === 'playlist'
                    && !(activeRoute.id === 'daily-recommend' && !randomSongs.length && (isRandomLoading || randomError))}
                loadState={activeRoute?.id === 'daily-recommend' && !randomSongs.length && (isRandomLoading || randomError)
                    ? { status: isRandomLoading ? 'skeleton' : 'error', playlist: createDailyRecommendationPlaylist(), error: new Error(t(randomError || '正在加载…')) }
                    : activeRoute?.type === 'playlist' ? playlistLoadState : { status: 'idle' }}
                leaving={leaving}
                playlist={viewingPlaylist}
                playlistInfo={playlistInfo}
                playlistSongs={playlistSongs}
                invalidSongCount={invalidViewingSongCount}
                ambientCoverUrl={ambientCoverUrl}
                songsMap={songsMap}
                currentSong={currentSong}
                isPlaying={isPlaying}
                isPersonalPlaylist={isViewingMemberPlaylist}
                showFavoriteAction
                headingRef={detailHeadingRef}
                onClose={closePlaylist}
                onRetry={activeRoute?.id === 'daily-recommend' ? handleRefreshRandomSongs : openPlaylist}
                onPlaySong={playSong}
                onToggleLiked={toggleLikedWithFeedback}
                isSongLiked={(song) => likedSongIdSet.has(String(song.id))}
                onInsertNext={insertNextWithFeedback}
                onAddToPlaylist={(song, event) => { event?.stopPropagation(); openAddToPlaylist(song); }}
                onOpenAssistant={() => onNavigate('assistant')}
                assistantAvailable={assistantAvailable}
                onOpenSearch={() => onNavigate('search')}
                onLoadMoreLibrarySongs={handleLoadMoreLibrarySongs}
                onChangeLibrarySort={handleChangeLibrarySort}
                onRefreshDailyRecommend={handleRefreshDailyRecommendInDetail}
                isRefreshingDailyRecommend={isRandomRefreshing}
                isDailyRecommendCoolingDown={isRandomCoolingDown}
                dailyRecommendationError={randomError}
            />
            {!(isViewingPlaylist && activeRoute?.type === 'playlist') && (
                activeRoute?.type === 'playlist' ? (
                    playlistLoadState.status === 'idle' ? <div className="app-page" role="status">{t("正在打开歌单…")}</div> : null
                ) : isArtistDrawerOpen && activeArtistData ? (
                    <ArtistDetailView
                        artist={activeArtistData}
                        onBack={() => {
                            if (returnToOriginRoute('/home') === 'replace') {
                                setIsArtistDrawerOpen(false);
                            }
                        }}
                        currentSong={currentSong}
                        isPlaying={isPlaying}
                        onPlaySong={playSong}
                        onInsertNext={insertNextWithFeedback}
                        onAddToPlaylist={(song, event) => { event?.stopPropagation(); openAddToPlaylist(song); }}
                        onToggleLiked={toggleLikedWithFeedback}
                        isSongLiked={(song) => likedSongIdSet.has(String(song.id))}
                        isAuthenticated
                    />
                ) : activeRoute?.type === 'album' ? (
                    <AlbumDetailView id={activeRoute.id} onBack={backToAlbumOrigin}
                        currentSong={currentSong} isPlaying={isPlaying} onPlaySong={playSong}
                        onInsertNext={insertNextWithFeedback} onAddToPlaylist={(song, event) => { event?.stopPropagation(); openAddToPlaylist(song); }}
                        onToggleLiked={toggleLikedWithFeedback} isSongLiked={(song) => likedSongIdSet.has(String(song.id))} />
                ) : activeRoute?.type === 'explore' ? (
                    <CatalogBrowserView route={activeRoute} onBack={() => backToContent('/discover')}
                        currentSong={currentSong} isPlaying={isPlaying} onPlaySong={playSong}
                        onInsertNext={insertNextWithFeedback} onAddToPlaylist={(song, event) => { event?.stopPropagation(); openAddToPlaylist(song); }}
                        onToggleLiked={toggleLikedWithFeedback} isSongLiked={(song) => likedSongIdSet.has(String(song.id))} />
                ) : activeRoute?.type === 'top-songs' || activeRoute?.type === 'top-artists' || activePage === 'stats' ? (
                    <ListeningStatsView
                        initialTab={activeRoute?.type === 'top-artists' || activeRoute?.tab === 'artists' ? 'artists' : 'songs'}
                        onBack={() => backToContent('/home')}
                        songsMap={songsMap}
                        currentSong={currentSong}
                        isPlaying={isPlaying}
                        playSong={playSong}
                        likedSongIdSet={likedSongIdSet}
                        onToggleLiked={toggleLikedWithFeedback}
                        onInsertNext={insertNextWithFeedback}
                        onAddToPlaylist={openAddToPlaylist}
                    />
                ) : isViewingAdmin ? (
                    <div className="collection-admin animate-[fade-in_0.3s_ease-out]" hidden={isHomeConcealed}>
                        <React.Suspense fallback={<div className="state-panel p-6 text-sm text-[var(--muted)]">{t("正在加载管理控制台…")}</div>}>
                            <AdminView onBack={() => setIsViewingAdmin(false)} />
                        </React.Suspense>
                    </div>
                ) : activePage === 'history' ? <PlayHistoryView onBack={() => backToContent('/home')}
                    likedSongIdSet={likedSongIdSet} onToggleLiked={toggleLikedWithFeedback}
                    onInsertNext={insertNextWithFeedback} onAddToPlaylist={openAddToPlaylist}
                    onOpenPlaylist={openPlaylist} />
                    : activePage === 'discover' ? <DiscoverView route={activeRoute}
                        currentSong={currentSong} isPlaying={isPlaying} onPlaySong={playSong}
                        onInsertNext={insertNextWithFeedback} onAddToPlaylist={(song, event) => { event?.stopPropagation(); openAddToPlaylist(song); }}
                        onToggleLiked={toggleLikedWithFeedback} isSongLiked={(song) => likedSongIdSet.has(String(song.id))} />
                    : activePage === 'search' ? <SearchView key={`${viewerKey}:${sessionToken}`} cache={searchCache} route={activeRoute} onBack={() => onNavigate('home')} songsMap={songsMap} />
                        : activePage === 'library' ? renderLibrary()
                            : activePage === 'settings' ? (isIngestActive ? null : <SettingsView route={activeRoute} section={activeRoute?.section} themePreference={themePreference} selectTheme={selectTheme} />)
                                : activePage === 'lyrics' ? <React.Suspense fallback={<p role="status">{t('正在打开歌词工作台…')}</p>}>
                                    <NativeLyricsWorkspace key={viewerKey} session={useUIStore.getState().authSession}
                                        songId={activeRoute?.songId} section={activeRoute?.section} />
                                </React.Suspense>
                                : null
            )}
        </div>
    </div>
);
}
