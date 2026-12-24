import { subscribeMusicSources } from '../services/musicSources.js';
import { artistIdentity, canUseLocalSongLibrary, canReferenceAccountSong,
  canRestartExternalSongSearch, continuedSongSearchWarnings, formatSearchSourceWarning } from '../utils/musicSource.js';
import { t } from '../i18n/index.js';
import React, { useEffect, useRef, useState } from 'react';
import { Search, Play, Loader2, X, FolderPlus, CheckSquare, MoreHorizontal, History, Music, Trash2, ChevronRight, Sparkles } from 'lucide-react';
import { useUIStore, showToast } from '../store/useUIStore';
import { usePlayerStore } from '../store/usePlayerStore';
import { planQueueEdit } from '../store/playerQueue.js';
import { useAccountPlaylists } from '../accountPlaylists.js';
import { useShallow } from 'zustand/react/shallow';
import { isPlayableSong, trackToSong } from '../utils.js';
import { useSourceAvailabilityRevision } from '../services/sourceAvailability.js';
import {
  loadRecentSearches,
  saveRecentSearchToStorage,
  removeRecentSearchFromStorage,
  clearRecentSearchesFromStorage,
  loadRecentSearchEntities,
  saveRecentSearchEntity,
  removeRecentSearchEntity,
  clearRecentSearchEntities,
} from '../utils/searchHistory.js';
import { resolveSongLanguage } from '../utils/songType.js';
import { getLanguageShortLabel } from '../constants/language.js';
import { getApiBaseUrl } from '../services/apiBase.js';
import { authenticatedFetch } from '../services/authenticatedFetch.js';
import { useCatalogPage, invalidateCatalogSearch } from '../hooks/useCatalogPage.js';
import { formatPath, returnToParentRoute, syncBrowserHistory } from '../utils/navigation.js';
import PageBackButton from './PageBackButton.jsx';
import ArtistCard from './catalog/ArtistCard.jsx';
import ArtistPreviewRow from './catalog/ArtistPreviewRow.jsx';
import SectionHeading from './catalog/SectionHeading.jsx';
import SongColumnShelf from './catalog/SongColumnShelf.jsx';
import AlbumPreviewGrid from './catalog/AlbumPreviewGrid.jsx';
import CollectionCard from './catalog/CollectionCard.jsx';
import PlaylistCover from './PlaylistCover.jsx';
import BatchSongBar from './catalog/BatchSongBar.jsx';
import ActionCircleButton from './catalog/ActionCircleButton.jsx';
import InfiniteSongLoader from './catalog/InfiniteSongLoader.jsx';
import CatalogReadState from './catalog/CatalogReadState.jsx';
import CatalogSkeleton from './catalog/CatalogSkeleton.jsx';
import { hasPreviewOverflow } from './catalog/previewVisibility.js';
import { useFavoriteSongAction } from '../hooks/useFavoriteSongAction.js';
import { insertNextWithFeedback, playFromDiscovery } from '../services/playerActions.js';
import { fetchSongById } from '../services/songApi.js';
import { resolveArtistRouteTarget } from '../services/catalogRead.js';

import { HighlightText } from './search/HighlightText.jsx';
import { SearchTrackRow } from './search/SearchTrackRow.jsx';
import SearchSongsHeader from './search/SearchSongsHeader.jsx';
import RecentSearchCard from './search/RecentSearchCard.jsx';
import { useEnabledSearchSources, buildSourceWarningMap } from './search/SearchSourceFilterBar.jsx';
import { SourceFilterMenuButton } from './ArtistSourceFilterButton.jsx';
import {
  MAX_SEARCH_BULK_SELECTION,
  resolveSelectedSearchSongs,
  toggleSearchBulkSelection,
} from './search/searchBulkSelection.js';

import { createSearchPageCache, searchPageKey } from '../utils/searchPageCache.js';

export { HighlightText };

const PAGE_SIZE = 20;

const getSearchApiBase = () => getApiBaseUrl();

export default function SearchView({ route, onBack, songsMap, cache }) {
  const [artistVisibleCount, setArtistVisibleCount] = useState(0);
  const [albumVisibleCount, setAlbumVisibleCount] = useState(0);
  const [songScrollOverflow, setSongScrollOverflow] = useState(false);
  const isAuthenticated = useUIStore((s) => Boolean(s.authSession.authenticated));
  const accountId = useUIStore((s) => s.authSession.authenticated ? s.authSession.user?.accountId : null);
  const openAddToPlaylist = useUIStore((s) => s.openAddToPlaylist);
  const { playSong, currentSong, isPlaying } = usePlayerStore(useShallow((s) => ({
    playSong: s.playSong,
    currentSong: s.currentSong,
    isPlaying: s.isPlaying,
  })));
  // 订阅源可用性变化：搜索结果保留灰歌展示，头部播放/插播按钮随实时资格重算。
  useSourceAvailabilityRevision();
  const {
    favoriteSongIds: likedIds,
    pendingSongIds: pendingLikedIds,
    justAddedSongIds: animatingLikedIds,
    toggleFavorite: toggleLiked,
    clearAddedAnimation,
  } = useFavoriteSongAction();

  const [query, setQuery] = useState(route?.query || '');
  const [draftQuery, setDraftQuery] = useState(route?.query || '');
  const [sourceFilter, setSourceFilter] = useState(route?.source || 'all');
  const [refreshVersion, setRefreshVersion] = useState(0);
  const composingRef = useRef(false);
  const catalogQuery = query;
  const searchCacheRef = useRef(cache || createSearchPageCache());
  const initialPage = searchCacheRef.current.get(searchPageKey(route?.query || '', route?.language || 'all', route?.source || 'all'));
  const [songs, setSongs] = useState(() => initialPage?.songs || []);
  const [songSourceWarnings, setSongSourceWarnings] = useState(() => initialPage?.sourceWarnings || []);
  const [nextCursor, setNextCursor] = useState(() => initialPage?.nextCursor ?? null);
  useEffect(() => {
    const handleSongUpdated = (event) => {
      const updated = event.detail;
      if (!updated?.id) return;
      setSongs((current) => current.map((song) => song.id === updated.id ? { ...song, ...updated } : song));
      searchCacheRef.current.updateSong(updated);
    };
    window.addEventListener('flaretune:catalog-song-updated', handleSongUpdated);
    return () => window.removeEventListener('flaretune:catalog-song-updated', handleSongUpdated);
  }, []);
  const [status, setStatus] = useState(initialPage ? 'ready' : 'idle');
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(() => initialPage?.hasMore || false);
  const [openMenuSongId, setOpenMenuSongId] = useState(null);
  const [isBulkSelecting, setIsBulkSelecting] = useState(false);
  const [selectedSongIds, setSelectedSongIds] = useState([]);
  const [subView, setSubView] = useState(route?.view || 'overview');

  // 语种筛选：'all' | 'zh' | 'en' | 'ja' | 'ko' | 'instrumental' | 'other'
  const [songSubCategory, setSongSubCategory] = useState(route?.language || 'all');
  const [isFiltering, setIsFiltering] = useState(false);
  const { sources: enabledSources, loaded: sourcesLoaded } = useEnabledSearchSources(isAuthenticated, accountId);
  const showSearchSource = sourceFilter === 'all' && enabledSources.length >= 2;

  useEffect(() => {
    if (!sourcesLoaded || sourceFilter === 'all') return;
    if (!enabledSources.some((item) => item.id === sourceFilter)) setSourceFilter('all');
  }, [enabledSources, sourcesLoaded, sourceFilter]);

  const accountPlaylists = useAccountPlaylists((state) => state.playlists);
  const [recentQueries, setRecentQueries] = useState(() => loadRecentSearches(accountId));
  const [recentEntities, setRecentEntities] = useState(() => loadRecentSearchEntities(accountId));
  const [activeIndex, setActiveIndex] = useState(-1);
  const inputRef = useRef(null);
  const searchGenerationRef = useRef(0);
  const loadMoreControllerRef = useRef(null);
  const loadMoreTokenRef = useRef(null);
  const pendingSongRetryRef = useRef(null);
  useEffect(() => subscribeMusicSources(() => {
    searchGenerationRef.current += 1;
    loadMoreControllerRef.current?.abort();
    searchCacheRef.current.clear();
    setSongs(previous => previous.filter(canUseLocalSongLibrary));
    setSongSourceWarnings([]);
    setRefreshVersion(value => value + 1);
  }), []);
  const prevQueryRef = useRef(initialPage ? (route?.query || '').trim() : '');
  const prevSubCategoryRef = useRef('all');

  const isMac = typeof navigator !== 'undefined' && /Mac|iPod|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '');

  const recordRecentEntity = (entity) => {
    setRecentEntities(saveRecentSearchEntity(entity, accountId));
  };

  const handleOpenArtist = async (artist, { applySourceFilter = true } = {}) => {
    const baseEntity = { ...artist, type: 'artist', coverUrl: artist.photoUrl || artist.coverUrl };
    const resolved = await resolveArtistRouteTarget(baseEntity);
    const entity = { ...resolved, type: 'artist', coverUrl: resolved.photoUrl || resolved.coverUrl };
    recordRecentEntity(entity);
    const drawerTarget = applySourceFilter && sourceFilter !== 'all' ? { ...entity, sourceFilter } : entity;
    useUIStore.getState().openArtistDrawer(drawerTarget);
  };

  const handleRemoveRecentEntity = (entity, e) => {
    e?.stopPropagation();
    setRecentEntities(removeRecentSearchEntity(entity, accountId));
  };

  const handleClearRecentEntities = () => {
    setRecentQueries(clearRecentSearchesFromStorage(accountId));
    setRecentEntities(clearRecentSearchEntities(accountId));
  };

  const handleSelectRecentQuery = (term) => {
    const clean = String(term || '').trim();
    if (!clean) return;
    setRecentQueries(saveRecentSearchToStorage(clean, accountId));
    setDraftQuery(clean);
    setQuery(clean);
    setSubView('overview');
  };

  const handleRemoveRecentQuery = (term, e) => {
    e?.stopPropagation();
    setRecentQueries(removeRecentSearchFromStorage(term, accountId));
  };

  useEffect(() => {
    inputRef.current?.focus();
    const handleFocusSearch = () => {
      if (inputRef.current) {
        inputRef.current.focus();
        inputRef.current.select();
      }
    };
    window.addEventListener('flaretune:focus-search', handleFocusSearch);
    return () => window.removeEventListener('flaretune:focus-search', handleFocusSearch);
  }, []);

  useEffect(() => {
    setQuery(route?.query || '');
    setDraftQuery(route?.query || '');
  }, [route?.query]);

  useEffect(() => {
    setSubView(route?.view || 'overview');
    setSongSubCategory(route?.language || 'all');
    setSourceFilter(route?.source || 'all');
  }, [route?.view, route?.language, route?.source]);

  useEffect(() => {
    syncBrowserHistory(formatPath({ type: 'page', page: 'search', query, view: subView, language: songSubCategory, source: sourceFilter }), { replace: true });
  }, [query, songSubCategory, sourceFilter, subView]);

  const refreshSearch = () => {
    const q = query.trim();
    const key = searchPageKey(q, songSubCategory, sourceFilter);
    if (status === 'ready' && canRestartExternalSongSearch(songSourceWarnings)) {
      pendingSongRetryRef.current = key;
    } else {
      searchCacheRef.current.delete(key);
    }
    invalidateCatalogSearch(q, songSubCategory, sourceFilter);
    setRefreshVersion(value => value + 1);
  };

  const submitSearch = () => {
    if (composingRef.current) return;
    const nextQuery = draftQuery.trim();
    if (nextQuery) {
      setRecentQueries(saveRecentSearchToStorage(nextQuery, accountId));
    }
    if (nextQuery === query.trim()) {
      if (status === 'loading' || isFiltering) return;
      refreshSearch();
    }
    setQuery(nextQuery);
    setDraftQuery(nextQuery);
    setSubView('overview');
  };
  const clearSearch = () => {
    setDraftQuery('');
    setQuery('');
    setSubView('overview');
  };

  const navigateResults = (view) => {
    const url = formatPath({ type: 'page', page: 'search', query, view, language: songSubCategory, source: sourceFilter });
    if (view === 'overview') {
      returnToParentRoute(url);
      return;
    }
    setSubView(view);
    syncBrowserHistory(url);
  };

  const exactIdSearch = /^id:/iu.test(catalogQuery.trim());
  const hasCatalogQuery = Boolean(catalogQuery.trim()) && !exactIdSearch;
  const activeSourceParam = sourceFilter === 'all' ? '' : sourceFilter;
  const artistResults = useCatalogPage('artists', { query: catalogQuery, language: songSubCategory, source: activeSourceParam, limit: 7, refreshKey: refreshVersion, retainWhileDisabled: true, recoverable: true,
    enabled: hasCatalogQuery && subView === 'overview' });
  const albumResults = useCatalogPage('albums', { query: catalogQuery, language: songSubCategory, source: activeSourceParam, limit: 10, refreshKey: refreshVersion, retainWhileDisabled: true, recoverable: true,
    enabled: hasCatalogQuery && subView === 'overview' });
  const fullArtistResults = useCatalogPage('artists', { query: catalogQuery, language: songSubCategory, source: activeSourceParam, limit: 20, recoverable: true, enabled: hasCatalogQuery && subView === 'artists' });
  const fullAlbumResults = useCatalogPage('albums', { query: catalogQuery, language: songSubCategory, source: activeSourceParam, limit: 20, recoverable: true, enabled: hasCatalogQuery && subView === 'albums' });

  useEffect(() => {
    const generation = searchGenerationRef.current + 1;
    searchGenerationRef.current = generation;
    loadMoreControllerRef.current?.abort();
    loadMoreControllerRef.current = null;
    setLoadingMore(false);
    const retryKey = pendingSongRetryRef.current;
    pendingSongRetryRef.current = null;
    if (!isAuthenticated) {
      setStatus('unauthorized');
      setSongs([]);
      setSongSourceWarnings([]);
      setHasMore(false);
      setIsFiltering(false);
      searchCacheRef.current.clear();
      prevQueryRef.current = '';
      return undefined;
    }
    const q = query.trim();
    if (!q) {
      setSongs([]);
      setSongSourceWarnings([]);
      setStatus('idle');
      setHasMore(false);
      setIsFiltering(false);
      prevQueryRef.current = '';
      return undefined;
    }

    if (/^id:/iu.test(q)) {
      const id = q.slice(3).trim();
      const controller = new AbortController();
      const settle = (nextStatus, song = null, warnings = []) => {
        if (controller.signal.aborted || generation !== searchGenerationRef.current) return;
        setSongs(song ? [song] : []);
        setSongSourceWarnings(warnings);
        setStatus(nextStatus);
      };
      setSongs([]);
      setSongSourceWarnings([]);
      setNextCursor(null);
      setHasMore(false);
      setIsFiltering(false);
      prevQueryRef.current = '';
      if (!/^[A-Za-z0-9_-]{1,256}$/u.test(id)) {
        settle('ready');
        return undefined;
      }
      setStatus('loading');
      void fetchSongById(id, { apiBase: getSearchApiBase(), signal: controller.signal, expectedAccountId: accountId })
        .then((song) => {
          // 单曲精确查找同样保留结果并置灰，不再把不可播结果替换成「歌曲不存在或无法播放」。
          settle('ready', song || null);
        })
        .catch((error) => {
          if (error.status === 404) settle('ready');
          else if (error.status === 401) settle('unauthorized');
          else settle('error');
        });
      return () => controller.abort();
    }

    // Full artist/album views have their own paged query. Song rows are only
    // needed by the overview and the full song view.
    if (subView === 'artists' || subView === 'albums') {
      setStatus('ready');
      setSongSourceWarnings([]);
      setIsFiltering(false);
      return undefined;
    }

    const queryChanged = prevQueryRef.current !== q;
    prevSubCategoryRef.current = songSubCategory;

    if (queryChanged) {
      prevQueryRef.current = q;
    }

    const cacheKey = searchPageKey(q, songSubCategory, sourceFilter);
    const keepResultsOnRetry = retryKey === cacheKey;
    const cached = searchCacheRef.current.get(cacheKey);
    if (cached && !keepResultsOnRetry) {
      setSongs(cached.songs);
      setHasMore(cached.hasMore);
      setNextCursor(cached.nextCursor ?? null);
      setSongSourceWarnings(cached.sourceWarnings || []);
      setStatus('ready');
      setIsFiltering(false);
      return undefined;
    }

    if (!keepResultsOnRetry) setSongSourceWarnings([]);
    const isInitialSearch = !keepResultsOnRetry && (queryChanged || status !== 'ready' || songs.length === 0);
    if (isInitialSearch) {
      setStatus('loading');
      setSongs([]);
      setHasMore(false);
      setIsFiltering(false);
    } else {
      setIsFiltering(true);
    }

    const controller = new AbortController();
    const searchFailed = () => {
      if (keepResultsOnRetry) showToast(t('搜索失败，请稍后重试。'));
      else setStatus('error');
      setIsFiltering(false);
    };
    const timer = setTimeout(async () => {
      try {
        const languageParam = songSubCategory === 'all'
          ? ''
          : `&language=${encodeURIComponent(songSubCategory)}`;
        const sourceParam = activeSourceParam ? `&source=${encodeURIComponent(activeSourceParam)}` : '';
        const res = await authenticatedFetch(`${getSearchApiBase()}/api/tracks/search?q=${encodeURIComponent(q)}&type=tracks&limit=${PAGE_SIZE}${languageParam}${sourceParam}`, {
          credentials: 'include',
          signal: controller.signal,
        });
        if (res.status === 401) {
          if (generation !== searchGenerationRef.current) return;
          setStatus('unauthorized');
          setSongSourceWarnings([]);
          setIsFiltering(false);
          return;
        }
        if (!res.ok) {
          if (generation !== searchGenerationRef.current) return;
          searchFailed();
          return;
        }
        const data = await res.json();
        if (generation !== searchGenerationRef.current) return;
        if (data?.ok !== true || !Array.isArray(data.data?.tracks)) throw new Error('Invalid search response');
        const batch = data.data.tracks.map(trackToSong).filter(Boolean);
        const cursor = data.data.nextCursor ?? null;
        const hasMoreBatch = Boolean(cursor);
        const sourceWarnings = data?.data?.sourceWarnings || [];
        if (keepResultsOnRetry && canRestartExternalSongSearch(sourceWarnings)) {
          setIsFiltering(false);
          return;
        }

        searchCacheRef.current.set(cacheKey, { songs: batch, hasMore: hasMoreBatch, sourceWarnings, nextCursor: cursor });

        setSongs(batch);
        setSongSourceWarnings(sourceWarnings);
        setHasMore(hasMoreBatch);
        setNextCursor(cursor);
        setStatus('ready');
        setIsFiltering(false);
      } catch (error) {
        if (error?.name !== 'AbortError' && generation === searchGenerationRef.current) {
          searchFailed();
        }
      }
    }, 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, isAuthenticated, accountId, songSubCategory, activeSourceParam, sourceFilter, subView, refreshVersion]);

  useEffect(() => {
    setActiveIndex(-1);
  }, [draftQuery, query, songSubCategory, sourceFilter]);

  useEffect(() => {
    if (activeIndex < 0) return;
    const activeEl = document.querySelector(`[data-search-nav-index="${activeIndex}"]`);
    if (activeEl) {
      activeEl.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
    }
  }, [activeIndex]);

  useEffect(() => {
    setIsBulkSelecting(false);
    setSelectedSongIds([]);
  }, [isAuthenticated, query, songSubCategory, sourceFilter]);

  const goHome = () => {
    onBack?.();
  };

  const matchedArtists = artistResults.items;
  const matchedPlaylists = React.useMemo(() => {
    const keyword = query.trim().toLowerCase();
    if (!keyword || exactIdSearch || (sourceFilter !== 'all' && sourceFilter !== 'local')) return [];
    return (accountPlaylists || []).filter((pl) => {
      const displayName = pl.kind === 'favorite' ? t('我的收藏') : (pl.name || '');
      return displayName.toLowerCase().includes(keyword)
        || String(pl.name || '').toLowerCase().includes(keyword)
        || String(pl.description || '').toLowerCase().includes(keyword);
    }).slice(0, 12);
  }, [accountPlaylists, exactIdSearch, query, sourceFilter]);

  const subFilterOptions = [
    { key: 'all', label: '全部' },
    { key: 'zh', label: '中文' },
    { key: 'en', label: '英语' },
    { key: 'ja', label: '日语' },
    { key: 'ko', label: '韩语' },
    { key: 'instrumental', label: '纯音乐' },
    { key: 'other', label: '其他' },
  ];

  const filteredSongs = songs;
  const hasPlayableSearchSongs = filteredSongs.some(isPlayableSong);

  const playSearchResult = (song) => {
    if (!isPlayableSong(song)) return false;
    if (!playFromDiscovery(song, filteredSongs)) return false;
    recordRecentEntity({ type: 'song', id: song.id, title: song.title, artist: song.artist, coverUrl: song.cover_url, song });
    return true;
  };

  const loadMore = async () => {
    if (loadingMore || loadMoreTokenRef.current || status !== 'ready' || !nextCursor || isFiltering) return true;
    const q = query.trim();
    if (!q) return true;
    const generation = searchGenerationRef.current;
    const token = {};
    loadMoreTokenRef.current = token;
    const controller = new AbortController();
    loadMoreControllerRef.current?.abort();
    loadMoreControllerRef.current = controller;
    setLoadingMore(true);
    try {
      const languageParam = songSubCategory === 'all' ? '' : `&language=${encodeURIComponent(songSubCategory)}`;
      const sourceParam = activeSourceParam ? `&source=${encodeURIComponent(activeSourceParam)}` : '';
      const res = await authenticatedFetch(`${getSearchApiBase()}/api/tracks/search?q=${encodeURIComponent(q)}&type=tracks&limit=${PAGE_SIZE}&cursor=${encodeURIComponent(nextCursor)}${languageParam}${sourceParam}`, {
        credentials: 'include',
        signal: controller.signal,
      });
      if (generation !== searchGenerationRef.current) return undefined;
      if (!res.ok) return false;
      const data = await res.json();
      if (generation !== searchGenerationRef.current) return undefined;
      if (data?.ok !== true || !Array.isArray(data.data?.tracks)) throw new Error('Invalid search response');
      const batch = data.data.tracks.map(trackToSong).filter(Boolean);
      const sourceWarnings = continuedSongSearchWarnings(songSourceWarnings, data?.data?.sourceWarnings || []);
      const followingCursor = data.data.nextCursor ?? null;
      const hasMoreBatch = Boolean(followingCursor);
      setSongs((prev) => {
        const seen = new Set(prev.map(s => String(s.id)));
        const extra = batch.filter(s => { if (seen.has(String(s.id))) return false; seen.add(String(s.id)); return true; });
        const next = [...prev, ...extra];
        const cacheKey = searchPageKey(q, songSubCategory, sourceFilter);
        searchCacheRef.current.set(cacheKey, { songs: next, hasMore: hasMoreBatch, sourceWarnings, nextCursor: followingCursor });
        return next;
      });
      setHasMore(hasMoreBatch);
      setNextCursor(followingCursor);
      setSongSourceWarnings(sourceWarnings);
      return true;
    } catch (error) {
      if (error?.name === 'AbortError') return undefined;
      return false;
    } finally {
      if (loadMoreTokenRef.current === token) {
        loadMoreTokenRef.current = null;
        if (loadMoreControllerRef.current === controller) loadMoreControllerRef.current = null;
        if (generation === searchGenerationRef.current) setLoadingMore(false);
      }
    }
  };

  const handleInputKeyDown = (e) => {
    if (e.nativeEvent?.isComposing || composingRef.current || e.keyCode === 229) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      if (draftQuery.trim() === query.trim() && activeIndex >= 0 && filteredSongs[activeIndex]) {
        const targetSong = filteredSongs[activeIndex];
        if (playSearchResult(targetSong)) showToast(t("已开始播放 {p0}", { p0: targetSong.title }));
        return;
      }
      submitSearch();
      return;
    }
    if (status !== 'ready' || filteredSongs.length === 0) {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (draftQuery || query) clearSearch();
        else goHome();
      }
      return;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((prev) => (prev < filteredSongs.length - 1 ? prev + 1 : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((prev) => (prev > 0 ? prev - 1 : filteredSongs.length - 1));
    } else if (e.key === 'Escape') {
      e.preventDefault();
      if (subView !== 'overview') {
        setSubView('overview');
      } else if (draftQuery || query) {
        clearSearch();
      } else {
        goHome();
      }
    }
  };

  const handlePlayAll = () => {
    const playableSongs = filteredSongs.filter(isPlayableSong);
    const firstPlayable = playableSongs[0];
    if (!firstPlayable) {
      showToast(t('暂无可播放歌曲'));
      return;
    }
    if (!playSong(firstPlayable, filteredSongs)) return;
    recordRecentEntity({
      type: 'song',
      id: firstPlayable.id,
      title: firstPlayable.title,
      artist: firstPlayable.artist,
      coverUrl: firstPlayable.cover_url,
      song: firstPlayable,
    });
    showToast(t("已开始播放全部 {p0} 首歌曲", { p0: playableSongs.length }));
  };

  const handleInsertAllNext = () => {
    if (!hasPlayableSearchSongs) return;
    const currentList = usePlayerStore.getState().playlist || [];
    const current = usePlayerStore.getState().currentSong;
    if (!current) {
      handlePlayAll();
      return;
    }
    const plan = planQueueEdit(currentList, current, filteredSongs, 'insert_next');
    if (plan.action !== 'update') {
      showToast(t('歌曲已在播放队列中'));
      return;
    }
    usePlayerStore.getState().setPlaylist(plan.playlist, { affectedSongIds: plan.affectedSongIds });
    showToast(t('已将 {p0} 首歌曲加入下一首播放', { p0: plan.affectedSongIds.length }));
  };

  const toggleBulkSong = (song, event) => {
    event?.stopPropagation();
    if (!canReferenceAccountSong(song)) return;
    setSelectedSongIds((current) => {
      const result = toggleSearchBulkSelection(current, song.id);
      if (result.limitReached) showToast(t("一次最多选择 {p0} 首歌曲", { p0: (MAX_SEARCH_BULK_SELECTION) }));
      return result.selectedIds;
    });
  };

  const closeBulkSelection = () => {
    setIsBulkSelecting(false);
    setSelectedSongIds([]);
  };

  const addBulkSelectionToPlaylist = () => {
    const selectedSongs = resolveSelectedSearchSongs(filteredSongs, selectedSongIds);
    if (selectedSongs.length === 0) return;
    openAddToPlaylist(selectedSongs);
    closeBulkSelection();
  };

  const canRetrySongSource = status === 'ready' && (subView === 'overview' || subView === 'songs')
    && canRestartExternalSongSearch(songSourceWarnings);
  const activeWarnings = subView === 'artists' ? (fullArtistResults.sourceWarnings || [])
    : subView === 'albums' ? (fullAlbumResults.sourceWarnings || [])
      : [...songSourceWarnings, ...(artistResults.sourceWarnings || []), ...(albumResults.sourceWarnings || [])];
  const sourceWarningMap = buildSourceWarningMap(activeWarnings, formatSearchSourceWarning);
  const sourceWarning = exactIdSearch ? songSourceWarnings[0] : (canRetrySongSource && formatSearchSourceWarning(songSourceWarnings)) || formatSearchSourceWarning(activeWarnings);
  const hasAnyActiveResults = subView === 'artists' ? fullArtistResults.items.length > 0
    : subView === 'albums' ? fullAlbumResults.items.length > 0
      : (filteredSongs.length > 0 || matchedArtists.length > 0 || albumResults.items.length > 0);
  const showTopSourceWarning = Boolean(sourceWarning) && (exactIdSearch || sourceFilter !== 'all' || !hasAnyActiveResults);

  const hasActiveFilters = songSubCategory !== 'all' || sourceFilter !== 'all';
  const showSourceFilterBar = enabledSources.length >= 2 && !exactIdSearch;
  const isSearching = status === 'loading' || isFiltering;
  const renderSearchTrackRow = (song, idx, detail = false) => (
    <SearchTrackRow
      key={song.id} song={song} songs={filteredSongs} query={query} currentSong={currentSong}
      variant={detail ? 'detail' : 'featured'} index={detail ? idx : undefined}
      isPlaying={isPlaying} isActiveNav={activeIndex === idx} navIndex={idx} /* is-active-nav */
      showSource={showSearchSource}
      liked={likedIds.has(String(song.id))} isPendingLiked={pendingLikedIds.has(String(song.id))}
      isPopAnimating={animatingLikedIds.has(String(song.id))} isMenuOpen={openMenuSongId === song.id}
      isBulkSelecting={isBulkSelecting} isBulkSelected={selectedSongIds.includes(String(song.id))}
      onPlay={playSearchResult} onToggleLiked={toggleLiked} onAnimationEnd={clearAddedAnimation}
      onAddToPlaylist={(selectedSong, event) => { event?.stopPropagation(); openAddToPlaylist(selectedSong); }}
      onToggleBulkSelection={toggleBulkSong} onInsertNext={insertNextWithFeedback}
      onToggleMenu={(songId) => setOpenMenuSongId((prev) => (prev === songId ? null : songId))}
      onCloseMenu={() => setOpenMenuSongId(null)}
      onOpenArtist={(artist) => handleOpenArtist(artist)}
      onOpenAlbum={(albumId) => { if (albumId) syncBrowserHistory(formatPath({ type: 'album', id: albumId })); }}
    />
  );

  return (
    <div className="app-page search-page">
      <div className="w-full pt-2 sm:pt-4">
        <form role="search" onSubmit={(event) => { event.preventDefault(); submitSearch(); }} className="search-bar-wrap search-page__bar mx-auto mb-8 flex w-full max-w-[560px] items-center gap-1 rounded-full pl-5 pr-1.5 py-1">
          <input
            ref={inputRef}
            value={draftQuery}
            onChange={(e) => setDraftQuery(e.target.value)}
            onCompositionStart={() => { composingRef.current = true; }}
            onCompositionEnd={() => { composingRef.current = false; }}
            onKeyDown={handleInputKeyDown}
            placeholder={t("搜索歌曲、歌手或专辑…")}
            aria-label={t("搜索曲库")}
            className="w-full min-w-0 bg-transparent text-sm font-medium text-[var(--ink)] placeholder:text-[var(--muted)] outline-none"
          />
          {draftQuery || query ? (
            <button
              type="button"
              onClick={clearSearch}
              aria-label={t("清空搜索")}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[var(--muted)] transition-colors hover:bg-[var(--line)] hover:text-[var(--ink)] cursor-pointer"
            >
              <X size={15} />
            </button>
          ) : !showSourceFilterBar && (
            <kbd
              role="button"
              tabIndex={0}
              onClick={() => { inputRef.current?.focus(); inputRef.current?.select(); }}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); inputRef.current?.focus(); inputRef.current?.select(); } }}
              className="search-kbd hidden sm:inline-flex shrink-0 whitespace-nowrap text-[11px] px-1.5 py-0.5 rounded-md cursor-pointer select-none transition-all active:scale-95 hover:bg-[var(--line-strong)] hover:text-[var(--ink)]"
              title={t("快捷键唤起搜索")}
            >
              {isMac ? '⌘K' : 'Ctrl K'}
            </kbd>
          )}
          {showSourceFilterBar && (
            <SourceFilterMenuButton
              sources={enabledSources}
              value={sourceFilter}
              onChange={setSourceFilter}
              warningMap={sourceWarningMap}
              onRetry={refreshSearch}
              compact
            />
          )}
          <button
            type="submit"
            aria-label={t('搜索')}
            aria-busy={isSearching || undefined}
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[var(--accent)] transition-colors hover:bg-[var(--line)] disabled:opacity-45 disabled:cursor-default"
            disabled={!draftQuery.trim() || isSearching}
          >
            {isSearching ? <Loader2 size={17} className="animate-spin" aria-hidden="true" /> : <Search size={18} aria-hidden="true" />}
          </button>
        </form>

        {showTopSourceWarning && (canRetrySongSource ? (
          <div className="app-inline-notice mb-5 text-sm text-[var(--muted)]">
            <span role="status">{t(sourceWarning)}</span>
            <button type="button" className="app-section-link" onClick={refreshSearch} disabled={loadingMore || isFiltering}>{t('重试')}</button>
          </div>
        ) : <p role="status" className="mx-auto mb-6 max-w-2xl text-center text-sm text-[var(--muted)]">{t(sourceWarning)}</p>)}

        {status === 'error' && (
          <div role="alert" className="app-inline-notice mb-5 text-sm">
            <span>{t("搜索失败，请稍后重试。")}</span>
            <button type="button" className="app-section-link" onClick={refreshSearch}>{t('重试')}</button>
          </div>
        )}

        {status === 'idle' && (
          <div className="w-full">
            {recentQueries.length > 0 || recentEntities.length > 0 ? (
              <div className="mb-8 space-y-5">
                <div className="flex items-center justify-between">
                  <span className="text-base font-bold text-[var(--ink)] tracking-tight select-none">{t("最近搜索")}</span>
                  <button
                    type="button"
                    onClick={handleClearRecentEntities}
                    className="text-sm font-medium text-[var(--muted)] transition-colors hover:text-[var(--danger)] cursor-pointer"
                    aria-label={t("清空最近搜索历史")}
                  >{t("清空")}</button>
                </div>
                {recentQueries.length > 0 && (
                  <div className="recent-search-chips" role="list" aria-label={t("最近搜索词")}>
                    {recentQueries.map((term) => (
                      <div key={term} role="listitem" className="recent-search-chip">
                        <button
                          type="button"
                          className="recent-search-chip__term"
                          onClick={() => handleSelectRecentQuery(term)}
                        >
                          <History size={13} aria-hidden="true" className="opacity-65 shrink-0" />
                          <span className="truncate max-w-[180px]">{term}</span>
                        </button>
                        <button
                          type="button"
                          className="recent-search-chip__remove"
                          onClick={(e) => handleRemoveRecentQuery(term, e)}
                          aria-label={t("移除搜索词 {p0}", { p0: term })}
                        >
                          <X size={12} aria-hidden="true" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                {recentEntities.length > 0 && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
                    {recentEntities.map((item) => (
                      <RecentSearchCard
                        key={item.type === 'song' ? `song-${item.id}` : `artist-${artistIdentity(item)}`}
                        item={item}
                        showSource={showSearchSource}
                        onPlaySong={(s) => {
                          playFromDiscovery(s, recentEntities.filter((entry) => entry.type === 'song').map((entry) => entry.song || entry));
                          showToast(t("已开始播放 {p0}", { p0: (s.title) }));
                        }}
                        onOpenArtist={(artist) => handleOpenArtist(artist, { applySourceFilter: false })}
                        onRemove={handleRemoveRecentEntity}
                      />
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <div className="py-16 text-center select-none">
                <div className="w-12 h-12 mx-auto mb-3 rounded-2xl bg-[var(--surface-raised)] border border-[var(--line)] flex items-center justify-center text-[var(--muted)] shadow-xs">
                  <Search size={20} />
                </div>
                <h3 className="text-sm font-bold text-[var(--ink)] mb-1">{t("探索曲库")}</h3>
              </div>
            )}
          </div>
        )}

        {exactIdSearch && status === 'ready' && !songs.length && !sourceWarning && <p className="theme-empty mx-auto max-w-2xl p-8 text-center text-sm">{t('歌曲不存在或无法播放')}</p>}
        {!exactIdSearch && subView === 'overview' && status === 'ready' && !canRetrySongSource && songs.length === 0 && matchedArtists.length === 0 && matchedPlaylists.length === 0 && albumResults.items.length === 0 && artistResults.status === 'ready' && albumResults.status === 'ready' && !artistResults.requestError && !albumResults.requestError && !hasActiveFilters && (
          <div className="theme-empty mx-auto max-w-2xl rounded-2xl p-8 text-center text-sm">{t("没有找到与“")}{query.trim()}{t("”匹配的内容。")}</div>
        )}

        {['ready', 'loading', 'error'].includes(status) && (status !== 'ready' || subView !== 'overview' || songs.length > 0 || matchedArtists.length > 0 || matchedPlaylists.length > 0 || albumResults.items.length > 0 || hasActiveFilters || artistResults.status !== 'ready' || albumResults.status !== 'ready' || artistResults.requestError || albumResults.requestError) && (
          <div className="w-full">
            {!exactIdSearch && subView === 'overview' && status === 'ready' && !canRetrySongSource && filteredSongs.length === 0 && matchedArtists.length === 0 && matchedPlaylists.length === 0 && albumResults.items.length === 0 && artistResults.status === 'ready' && albumResults.status === 'ready' && !artistResults.requestError && !albumResults.requestError && (
              <div className="theme-empty mx-auto my-6 rounded-2xl p-8 text-center text-sm">
                <p className="mb-3 text-[var(--muted)]">{t("当前筛选下没有与“")}{query.trim()}{t("”匹配的内容。")}</p>
                {hasActiveFilters && (
                  <button
                    type="button"
                    onClick={() => { setSongSubCategory('all'); setSourceFilter('all'); }}
                    className="secondary-button inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold"
                  >{t("重置筛选")}</button>
                )}
              </div>
            )}

            {/* 概览模式 (Search Overview) */}
            <div hidden={subView !== 'overview'} style={subView === 'overview' ? undefined : { display: 'none' }}>
                {/* 歌手 */}
                {!exactIdSearch && (matchedArtists.length > 0 || artistResults.status !== 'ready' || artistResults.requestError) && (
                  <div className="mb-8">
                    <div className="mb-3 px-1 flex items-center justify-between">
                      <SectionHeading title={t("歌手")} onViewAll={hasPreviewOverflow({
                        renderedCount: Math.min(matchedArtists.length, 6), visibleCount: artistVisibleCount,
                        totalCount: artistResults.total ?? matchedArtists.length, hasMore: artistResults.hasMore,
                      }) ? () => navigateResults('artists') : null} />
                    </div>
                    <CatalogReadState resource={artistResults} type="artists" overview>
                    <ArtistPreviewRow artists={matchedArtists.slice(0, 6)} onVisibleCountChange={setArtistVisibleCount}
                      showSource={showSearchSource}
                      onOpen={(artist) => {
                        handleOpenArtist(artist);
                      }} />
                    </CatalogReadState>
                  </div>
                )}

                {/* 2. 歌单 (Matched Personal Playlists) */}
                {matchedPlaylists.length > 0 && (
                  <div className="mb-8">
                    <div className="mb-3 px-1">
                      <SectionHeading title={t("歌单")} />
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4">
                      {matchedPlaylists.map((pl) => (
                        <CollectionCard
                          key={pl.id}
                          showSource={showSearchSource}
                          title={pl.kind === 'favorite' ? t('我的收藏') : pl.name}
                          subtitle={t('{p0} 首', { p0: pl.songCount || 0 })}
                          onClick={() => syncBrowserHistory(formatPath({ type: 'playlist', id: pl.id }))}
                          cover={<PlaylistCover playlist={pl} songsMap={songsMap} />}
                        />
                      ))}
                    </div>
                  </div>
                )}

                {/* 3. 单曲紧凑预览 (Songs Preview) */}
                {(songs.length > 0 || status === 'loading') && (
                  <div className="mb-8">
                    <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2 px-1">
                      <SectionHeading title={t("单曲")} onViewAll={hasPreviewOverflow({
                        renderedCount: Math.min(filteredSongs.length, 20),
                        visibleCount: Math.min(filteredSongs.length, 20), totalCount: songs.length,
                        hasMore, scrollOverflow: songScrollOverflow,
                      }) ? () => navigateResults('songs') : null} />
                      <div className="action-btn-group">
                        <ActionCircleButton
                          icon={CheckSquare}
                          label={isBulkSelecting ? t("退出多选") : t("多选")}
                          active={isBulkSelecting}
                          pressed={isBulkSelecting}
                          onClick={() => { setIsBulkSelecting(prev => !prev); setSelectedSongIds([]); }}
                          disabled={filteredSongs.length === 0}
                        />
                        <ActionCircleButton
                          label={t("播放全部")}
                          onClick={handlePlayAll}
                          disabled={!hasPlayableSearchSongs}
                        >
                          <Play size={16} fill="currentColor" className="ml-0.5" aria-hidden="true" />
                        </ActionCircleButton>
                      </div>
                    </div>

                    {isBulkSelecting && (
                      <BatchSongBar
                        songs={filteredSongs.slice(0, 20)}
                        selectedIds={new Set(selectedSongIds)}
                        onToggleSelectAll={() => setSelectedSongIds(filteredSongs.slice(0, 20).map((s) => String(s.id)))}
                        onClearSelection={() => setSelectedSongIds([])}
                        onExit={closeBulkSelection}
                        onAddToPlaylist={(selectedSongs) => {
                          openAddToPlaylist(selectedSongs);
                          closeBulkSelection();
                        }}
                      />
                    )}

                    {status === 'loading' ? <CatalogSkeleton type="songs" /> : <SongColumnShelf key={`${query}:${songSubCategory}:${sourceFilter}`} label={t("单曲")}
                      onOverflowChange={setSongScrollOverflow}>
                      {filteredSongs.slice(0, 20).map((song, idx) => renderSearchTrackRow(song, idx))}
                    </SongColumnShelf>}
                  </div>
                )}

                {!exactIdSearch && (albumResults.items.length > 0 || albumResults.status !== 'ready' || albumResults.requestError) && (
                  <div className="mb-8">
                    <div className="mb-3 px-1"><SectionHeading title={t("专辑")} onViewAll={hasPreviewOverflow({
                      renderedCount: Math.min(albumResults.items.length, 10), visibleCount: albumVisibleCount,
                      totalCount: albumResults.total ?? albumResults.items.length, hasMore: albumResults.hasMore,
                    }) ? () => navigateResults('albums') : null} /></div>
                    <CatalogReadState resource={albumResults} type="albums" overview>
                    <AlbumPreviewGrid albums={albumResults.items.slice(0, 10)}
                      onVisibleCountChange={setAlbumVisibleCount}
                      showSource={showSearchSource}
                      onOpen={(album) => syncBrowserHistory(formatPath({ type: 'album', id: album.id }))} />
                    </CatalogReadState>
                  </div>
                )}
            </div>

            {subView === 'songs' && (
              <div className="full-song-page">
                <SearchSongsHeader disabled={filteredSongs.length === 0} playbackDisabled={!hasPlayableSearchSongs} isBulkSelecting={isBulkSelecting}
                  selectedCount={selectedSongIds.length} onBack={() => navigateResults('overview')}
                  onPlayAll={handlePlayAll} onInsertAllNext={handleInsertAllNext} onToggleBulkSelection={() => { setIsBulkSelecting(prev => !prev); setSelectedSongIds([]); }} />

                {isBulkSelecting && (
                  <BatchSongBar
                    songs={filteredSongs}
                    selectedIds={new Set(selectedSongIds)}
                    onToggleSelectAll={() => setSelectedSongIds(filteredSongs.slice(0, MAX_SEARCH_BULK_SELECTION).map((s) => String(s.id)))}
                    onClearSelection={() => setSelectedSongIds([])}
                    onExit={closeBulkSelection}
                    onAddToPlaylist={(selectedSongs) => {
                      openAddToPlaylist(selectedSongs);
                      closeBulkSelection();
                    }}
                  />
                )}

                {status === 'loading' && <CatalogSkeleton type="songs" overview={false} trackGridClassName="track-list track-list--detail full-song-list" />}
                <div className={`track-list track-list--detail full-song-list transition-opacity duration-200 ${isFiltering ? 'opacity-50 pointer-events-none' : 'opacity-100'}`}>
                  {filteredSongs.map((song, idx) => renderSearchTrackRow(song, idx, true))}
                </div>

                <InfiniteSongLoader
                  enabled={status === 'ready' && filteredSongs.length > 0}
                  hasMore={hasMore}
                  loadingMore={loadingMore}
                  onLoadMore={loadMore}
                  resetKey={`${query}:${songSubCategory}:${sourceFilter}`}
                />
              </div>
            )}
            {(subView === 'artists' || subView === 'albums') && (
              <div>
                <PageBackButton onClick={() => navigateResults('overview')} className="mb-5" />
                <h2 className="text-2xl sm:text-3xl font-bold mb-7">{subView === 'artists' ? t("歌手") : t("专辑")}</h2>
                {subView === 'artists' ? (
                  <>
                    <CatalogReadState resource={fullArtistResults} type="artists" emptyLabel={t('暂无歌手')}>
                    <div className="artist-full-grid">
                      {fullArtistResults.items.map((artist) => <ArtistCard key={artist.id || artist.name} artist={artist} showSource={showSearchSource} onOpen={() => {
                        handleOpenArtist(artist);
                      }} />)}
                    </div>
                    </CatalogReadState>
                    {fullArtistResults.hasMore && <button type="button" className="secondary-button mt-6 px-4 py-2" onClick={fullArtistResults.loadMore} disabled={fullArtistResults.loadingMore || fullArtistResults.refreshing}>{fullArtistResults.loadingMore ? t("加载中…") : t("加载更多")}</button>}
                  </>
                ) : (
                  <>
                    <CatalogReadState resource={fullAlbumResults} type="albums" emptyLabel={t('暂无专辑')}>
                    <AlbumPreviewGrid albums={fullAlbumResults.items} maxRows={Infinity}
                      showSource={showSearchSource}
                      onOpen={(album) => syncBrowserHistory(formatPath({ type: 'album', id: album.id }))} />
                    </CatalogReadState>
                    {fullAlbumResults.hasMore && <button type="button" className="secondary-button mt-6 px-4 py-2" onClick={fullAlbumResults.loadMore} disabled={fullAlbumResults.loadingMore || fullAlbumResults.refreshing}>{fullAlbumResults.loadingMore ? t("加载中…") : t("加载更多")}</button>}
                  </>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
