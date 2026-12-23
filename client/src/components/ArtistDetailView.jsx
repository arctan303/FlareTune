import { useMusicSourcesRevision } from '../hooks/useMusicSourcesRevision.js';
import { getMusicSourcesRevision } from '../services/musicSources.js';
import { sourceLabel } from '../utils/catalogIdentity.js';
import { collectArtistSources, filterArtistCatalogBySource } from '../utils/artistSourceFilter.js';
import { artistIdentity, canonicalArtist, isExternalEntity, isGroupArtistId, isValidSourceId } from '../utils/musicSource.js';
import { t } from '../i18n/index.js';
import React, { useState, useEffect, useMemo, useRef } from 'react';
import { CheckSquare, FolderPlus, Play, Pause, ListPlus, Shuffle } from 'lucide-react';
import LazyImage from './LazyImage.jsx';
import TrackRow from './TrackRow.jsx';
import BatchSongBar from './catalog/BatchSongBar.jsx';
import { enqueueWithFeedback, playShuffledWithFeedback } from '../services/playerActions.js';
import { hydrateSong, isPlayableSong } from '../utils.js';
import {
  getArtistPhotoApiBase,
  ARTIST_PHOTO_CACHE,
  preloadAndDecodeImage,
  publishArtistPhotoUpdate,
} from '../hooks/useArtistPhotos.js';
import { showToast, useUIStore } from '../store/useUIStore.js';
import { usePlayerStore } from '../store/usePlayerStore.js';
import { authenticatedFetch } from '../services/authenticatedFetch.js';
import { readArtist, resolveArtistByName } from '../services/catalogRead.js';
import { invalidateArtistCatalog, useCatalogPage } from '../hooks/useCatalogPage.js';
import { usePrivateMediaImage } from '../hooks/usePrivateMediaSource.js';
import SongColumnShelf from './catalog/SongColumnShelf.jsx';
import AlbumPreviewGrid from './catalog/AlbumPreviewGrid.jsx';
import CatalogSkeleton from './catalog/CatalogSkeleton.jsx';
import CatalogReadState from './catalog/CatalogReadState.jsx';
import SectionHeading from './catalog/SectionHeading.jsx';
import { hasPreviewOverflow } from './catalog/previewVisibility.js';
import PageBackButton from './PageBackButton.jsx';
import { formatPath, returnToParentRoute, syncBrowserHistory } from '../utils/navigation.js';
import ArtistPhotoMenu from './ArtistPhotoMenu.jsx';
import ArtistSourceFilterButton from './ArtistSourceFilterButton.jsx';
import { libraryEntityReference } from '../personalLibrary.js';

export default function ArtistDetailView({
  artist,
  onBack,
  currentSong,
  isPlaying,
  onPlaySong,
  onInsertNext,
  onAddToPlaylist,
  onToggleLiked,
  isSongLiked,
  isAuthenticated,
}) {
  const containerRef = useRef(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [songScrollOverflow, setSongScrollOverflow] = useState(false);
  const [albumVisibleCount, setAlbumVisibleCount] = useState(0);
  const [isSelecting, setIsSelecting] = useState(false);
  const [selectedIds, setSelectedIds] = useState(() => new Set());
  const [selectedSource, setSelectedSource] = useState(() => artist?.sourceFilter || 'all');
  const latestSourceFilter = useRef(selectedSource);
  latestSourceFilter.current = selectedSource;
  const session = useUIStore(state => state.authSession);
  const playbackCollectionKey = usePlayerStore(state => state.playbackCollectionKey);
  const [identifiedArtist, setIdentifiedArtist] = useState(null);
  const routeName = artist?.name;
  const routeSource = artist?.source;
  const identified = identifiedArtist?.routeName === routeName && identifiedArtist?.routeSource === routeSource
    ? identifiedArtist?.artist : null;
  const artistId = artist?.id || identified?.id;
  const artistSource = routeSource || identified?.source;

  const currentSubView = artist?.view || 'overview';
  const latestView = useRef(currentSubView);
  latestView.current = currentSubView;
  const forwarded = useRef(null);

  useEffect(() => {
    setIsSelecting(false);
    setSelectedIds(new Set());
  }, [artist?.id, artist?.name, currentSubView]);

  useEffect(() => {
    setSelectedSource(artist?.sourceFilter || 'all');
  }, [artist?.id, artist?.name, artist?.sourceFilter]);

  const navigateSubView = (targetView) => {
    const activeFilter = selectedSource && selectedSource !== 'all' ? selectedSource : undefined;
    const filterPatch = activeFilter ? { sourceFilter: activeFilter } : {};
    const { sourceFilter: _ignored, ...baseArtist } = artist || {};
    if (targetView === 'overview') {
      const overviewUrl = formatPath({ type: 'artist', name: routeName, id: artistId, source: artistSource, view: 'overview', ...filterPatch });
      if (returnToParentRoute(overviewUrl) === 'replace') {
        useUIStore.getState().openArtistDrawer({ ...baseArtist, id: artistId, source: artistSource, view: 'overview', ...filterPatch });
      }
      return;
    }
    syncBrowserHistory(formatPath({ type: 'artist', name: routeName, id: artistId, source: artistSource, view: targetView, ...filterPatch }));
    useUIStore.getState().openArtistDrawer({ ...baseArtist, id: artistId, source: artistSource, view: targetView, ...filterPatch });
  };

  // 监听祖先滚动容器的滚动进度，实现 Apple Music 视差虚化与元素蜕变
  useEffect(() => {
    const scrollEl = containerRef.current?.closest('.collection-scroll') || window;
    const handleScroll = () => {
      const top = scrollEl === window ? window.scrollY : scrollEl.scrollTop;
      setScrollTop(top || 0);
    };
    scrollEl.addEventListener('scroll', handleScroll, { passive: true });
    handleScroll();
    return () => scrollEl.removeEventListener('scroll', handleScroll);
  }, []);

  const sourceRevision = useMusicSourcesRevision();
  const artistKey = artistId || artistIdentity(artist);
  const collectionKey = `artist:${artistKey}`;
  const isExternalArtist = isExternalEntity({ id: artistId, source: artistSource });
  const [remoteArtist, setRemoteArtist] = useState(null);
  const matchesRoute = remoteArtist?.key === artistKey || remoteArtist?.data?.id === artistKey;
  const profile = matchesRoute && (!isExternalArtist || remoteArtist.revision === sourceRevision) ? remoteArtist.data : null;
  const artistAliases = profile?.artistAliases || [];
  const isGroup = isGroupArtistId(artistId) || Boolean(profile?.group);
  const hasArtistLinks = isGroup || artistAliases.length > 1;
  const primaryArtist = artistAliases.find(alias => alias.id === profile?.canonicalArtistId);
  const identities = artistAliases.length ? artistAliases : [profile || artist];
  const groupAliases = isGroup ? (profile?.group?.aliases || profile?.metadata?.aliases || []) : [];
  const sources = [...new Set(identities.map(item => sourceLabel(item?.source)).filter(Boolean))];
  const otherNames = [...new Set([
    ...identities.flatMap(item => [item?.name, item?.originalName, ...(item?.metadata?.aliases || item?.aliases || [])]),
    ...groupAliases,
  ].filter(name => name && name !== profile?.name))];
  const photoArtistId = isGroup ? null : hasArtistLinks
    ? (primaryArtist?.source === 'local' ? primaryArtist.id : null)
    : (isExternalArtist ? null : artistId);
  const artistName = profile?.name || identified?.name || (routeName && routeName !== artistId ? routeName : t('歌手'));
  const fallbackCover = profile?.photoUrl || profile?.coverUrl || identified?.coverUrl || artist?.coverUrl || '';
  const [artistPhoto, setArtistPhoto] = useState(null);
  const [isPhotoLoading, setIsPhotoLoading] = useState(false);
  const photoReadVersion = useRef(0);
  const photoOwner = useRef(null);
  const currentPhotoOwner = photoArtistId && session?.user?.accountId ? `${session.user.accountId}:${photoArtistId}` : null;
  photoOwner.current = currentPhotoOwner;

  const [fetchedSongs, setFetchedSongs] = useState([]);
  const artistGenerationRef = useRef(0);
  const songsOwnerRef = useRef(null);
  const [songsStatus, setSongsStatus] = useState('loading');
  const [retryVersion, setRetryVersion] = useState(0);
  const retryArtist = () => setRetryVersion(value => value + 1);
  const [artistPage, setArtistPage] = useState({ hasMore: false, total: 0, loadingMore: false });
  const profileSources = profile?.group?.sources ?? profile?.sources;
  const availableSources = useMemo(() => {
    if (Array.isArray(profileSources) && profileSources.length) {
      return [...new Set(profileSources)].filter(isValidSourceId)
        .sort((a, b) => (a === 'local' ? -1 : b === 'local' ? 1 : a.localeCompare(b)));
    }
    return collectArtistSources({ artistAliases });
  }, [profileSources, artistAliases]);
  const activeSourceFilter = availableSources.length >= 2 && availableSources.includes(selectedSource)
    ? selectedSource : 'all';
  // Aggregated artists page each source on the server so filtered lists keep paging.
  const serverSourceFilter = isGroup && activeSourceFilter !== 'all' ? activeSourceFilter : undefined;
  const localAlbumResults = useCatalogPage('albums', { artist: artistId || '',
    limit: currentSubView === 'albums' ? 50 : 10, enabled: !isExternalArtist && !hasArtistLinks && Boolean(artistId), recoverable: true });
  const albumResults = !artistId || isExternalArtist || hasArtistLinks
    ? { items: profile?.albums || [], status: songsStatus, hasMore: false, total: profile?.albums?.length ?? 0, retry: retryArtist }
    : localAlbumResults;

  useEffect(() => {
    if (artistId || !routeName) return;
    const controller = new AbortController();
    setFetchedSongs([]);
    setArtistPage({ hasMore: false, total: 0, loadingMore: false });
    setSongsStatus('loading');
    resolveArtistByName(routeName, { source: routeSource, signal: controller.signal }).then(resolved => {
      if (controller.signal.aborted || sourceRevision !== getMusicSourcesRevision()) return;
      if (!resolved) { setSongsStatus('error'); return; }
      setIdentifiedArtist({ routeName, routeSource, artist: resolved });
      const filterPatch = artist?.sourceFilter && artist.sourceFilter !== 'all' ? { sourceFilter: artist.sourceFilter } : {};
      useUIStore.getState().openArtistDrawer({ ...artist, ...resolved, view: currentSubView, ...filterPatch });
      syncBrowserHistory(formatPath({ type: 'artist', ...resolved, view: currentSubView, ...filterPatch }), { replace: true });
    }).catch(() => { if (!controller.signal.aborted) setSongsStatus('error'); });
    return () => controller.abort();
  }, [artistId, routeName, routeSource, sourceRevision, currentSubView, retryVersion]);

  useEffect(() => {
    const generation = ++artistGenerationRef.current;
    const id = artistId;
    if (!id) return;
    const controller = new AbortController();
    const owner = `${artistKey}:${serverSourceFilter || 'all'}:${isExternalArtist ? sourceRevision : 0}`;
    // The old URL already returned the complete primary profile. Reuse it once
    // on replaceState, including its cursor, without registering a second visit.
    const loaded = forwarded.current;
    forwarded.current = null;
    if (loaded?.id === id && loaded.revision === sourceRevision && loaded.retry === retryVersion
      && (loaded.sourceFilter || 'all') === (serverSourceFilter || 'all')) {
      songsOwnerRef.current = owner;
      return;
    }
    const changedArtist = songsOwnerRef.current !== owner;
    if (changedArtist) setFetchedSongs([]);
    songsOwnerRef.current = owner;
    setArtistPage(previous => ({ ...(changedArtist ? { hasMore: false, total: 0 } : previous), error: false, loadingMore: false }));
    setSongsStatus('loading');
    readArtist(id, {
      signal: controller.signal,
      visit: !isGroup && !serverSourceFilter,
      ...(serverSourceFilter ? { source: serverSourceFilter } : {}),
    })
      .then((data) => {
        if (controller.signal.aborted || (generation !== artistGenerationRef.current || (isExternalArtist && sourceRevision !== getMusicSourcesRevision()))) return;
        const primary = canonicalArtist(data);
        setRemoteArtist({ key: artistKey, data: primary, revision: sourceRevision });
        if (primary.canonicalArtistId && primary.id !== id) {
          const preservedFilter = latestSourceFilter.current && latestSourceFilter.current !== 'all'
            ? latestSourceFilter.current
            : (artist?.sourceFilter && artist.sourceFilter !== 'all' ? artist.sourceFilter : undefined);
          const route = {
            id: primary.id,
            name: primary.name,
            source: primary.source,
            view: latestView.current,
            ...(preservedFilter ? { sourceFilter: preservedFilter } : {}),
          };
          forwarded.current = { id: route.id, revision: sourceRevision, retry: retryVersion,
            sourceFilter: serverSourceFilter || 'all' };
          useUIStore.getState().openArtistDrawer(route);
          syncBrowserHistory(formatPath({ type: 'artist', ...route }), { replace: true });
        }
        setFetchedSongs(data.songs);
        setArtistPage({ hasMore: data.hasMore, nextCursor: data.nextCursor, total: data.total,
          sourceWarnings: data.sourceWarnings, loadingMore: false });
        setSongsStatus('ready');
      })
      .catch((error) => { if (error.name !== 'AbortError' && !controller.signal.aborted && generation === artistGenerationRef.current && (!isExternalArtist || sourceRevision === getMusicSourcesRevision())) { console.warn('获取歌手歌曲失败:', error); setSongsStatus('error'); } });
    return () => controller.abort();
  }, [artistKey, isGroup, serverSourceFilter, isExternalArtist ? sourceRevision : 0, retryVersion]);

  const loadMoreArtistSongs = async () => {
    if (!artistPage.hasMore || artistPage.loadingMore) return;
    const generation = artistGenerationRef.current;
    setArtistPage((previous) => ({ ...previous, loadingMore: true, error: false }));
    try {
      const data = await readArtist(profile?.canonicalArtistId || artistId, {
        cursor: artistPage.nextCursor,
        ...(serverSourceFilter ? { source: serverSourceFilter } : {}),
      });
      if ((generation !== artistGenerationRef.current || (isExternalArtist && sourceRevision !== getMusicSourcesRevision()))) return;
      setFetchedSongs((previous) => [...previous, ...data.songs]);
      setArtistPage(previous => ({ hasMore: data.hasMore, nextCursor: data.nextCursor, total: data.total,
        sourceWarnings: [...(previous.sourceWarnings || []), ...(data.sourceWarnings || [])], loadingMore: false }));
    } catch {
      if ((generation !== artistGenerationRef.current || (isExternalArtist && sourceRevision !== getMusicSourcesRevision()))) return;
      setArtistPage((previous) => ({ ...previous, loadingMore: false, error: true }));
    }
  };

  // 解析并格式化歌曲列表
  const songs = useMemo(() => {
    if (isExternalArtist && !profile) return [];
    if (profile && fetchedSongs.length > 0) {
      return fetchedSongs.map((s) => hydrateSong(s));
    }
    if (Array.isArray(artist?.songs) && artist.songs.length > 0) {
      return artist.songs.map((s) => hydrateSong(s));
    }
    return [];
  }, [artist?.songs, fetchedSongs, isExternalArtist, profile]);

  const albums = albumResults.items;
  const showSourceLabels = availableSources.length >= 2 && activeSourceFilter === 'all';
  const { songs: filteredSongs, albums: filteredAlbums } = useMemo(
    () => filterArtistCatalogBySource({ songs, albums, source: activeSourceFilter }),
    [songs, albums, activeSourceFilter],
  );
  const filteredAlbumResults = useMemo(() => ({
    ...albumResults,
    items: filteredAlbums,
    total: activeSourceFilter === 'all' ? (albumResults.total ?? filteredAlbums.length) : filteredAlbums.length,
    hasMore: activeSourceFilter === 'all' && albumResults.hasMore,
  }), [albumResults, filteredAlbums, activeSourceFilter]);
  const partialSources = Boolean(artistPage.sourceWarnings?.length);
  const sourceWarning = partialSources && <div role="status" className="app-inline-notice mb-4">
    <span>{t('部分音源暂不可用。')}</span>
    <button type="button" className="app-section-link" onClick={retryArtist} disabled={songsStatus === 'loading'}>{t('重试')}</button>
  </div>;
  const songFailure = (songsStatus === 'error' || artistPage.error) && <div role="alert" className="app-inline-notice mb-4">
    <span>{artistId ? t('歌曲加载失败') : t('{p0}加载失败', { p0: t('歌手') })}</span>
    <button type="button" className="app-section-link" onClick={artistPage.error ? loadMoreArtistSongs : retryArtist} disabled={artistPage.loadingMore}>{t('重试')}</button>
    {!artistId && <button type="button" className="app-section-link"
      onClick={() => syncBrowserHistory(formatPath({ type: 'page', page: 'search', query: routeName, view: 'artists' }))}>{t('搜索')}</button>}
  </div>;
  const openAlbum = (album) => syncBrowserHistory(formatPath({ type: 'album', id: album.id }));

  // 获取歌手高清写真
  useEffect(() => {
    if (!session?.authenticated || !currentPhotoOwner) {
      setArtistPhoto(null);
      setIsPhotoLoading(false);
      return;
    }

    if (ARTIST_PHOTO_CACHE.has(photoArtistId)) {
      const cached = ARTIST_PHOTO_CACHE.get(photoArtistId);
      if (Array.isArray(cached) && cached.length > 0 && cached[0]?.url) {
        setArtistPhoto({ owner: currentPhotoOwner, photo: cached[0] });
        setIsPhotoLoading(false);
        preloadAndDecodeImage(cached[0].url);
        return;
      }
    }

    const version = ++photoReadVersion.current;
    let isCancelled = false;
    setArtistPhoto(null);
    setIsPhotoLoading(true);

    const apiBase = getArtistPhotoApiBase();
    const query = new URLSearchParams({ id: photoArtistId });
    authenticatedFetch(`${apiBase}/api/artist-photo?${query}`, { credentials: 'include' })
      .then((res) => res.json())
      .then(async (data) => {
        if (isCancelled || version !== photoReadVersion.current) return;
        const photos = data?.data?.photos || [];
        ARTIST_PHOTO_CACHE.set(photoArtistId, photos);
        if (photos.length > 0 && photos[0]?.url) {
          const photoUrl = photos[0].url;
          await preloadAndDecodeImage(photoUrl);
          if (!isCancelled && version === photoReadVersion.current) {
            setArtistPhoto({ owner: currentPhotoOwner, photo: photos[0] });
          }
        }
      })
      .catch((err) => {
        console.warn('Failed to fetch artist photo for view:', err);
      })
      .finally(() => {
        if (!isCancelled && version === photoReadVersion.current) setIsPhotoLoading(false);
      });

    return () => {
      isCancelled = true;
    };
  }, [photoArtistId, currentPhotoOwner, session?.authenticated]);

  // 视觉大片兜底：写真优先 -> 外部传入封面 -> 第一首歌曲专辑封面
  const firstSongCover = songs.length > 0 ? (songs[0].cover_url || songs[0].coverUrl) : '';
  const currentPhoto = artistPhoto?.owner === currentPhotoOwner ? artistPhoto?.photo : null;
  const displayAvatar = currentPhoto?.url || fallbackCover || firstSongCover;
  const canManagePhotos = session?.authenticated && !session.mustChangePassword && Boolean(currentPhotoOwner);
  const groupRecord = isGroup ? (profile?.group || null) : null;
  const groupId = isGroup
    ? (profile?.canonicalArtistId && isGroupArtistId(profile.canonicalArtistId) ? profile.canonicalArtistId : artistId)
    : null;
  const filteredMember = isGroup && activeSourceFilter !== 'all'
    ? (groupRecord?.members || artistAliases).find(member => member.source === activeSourceFilter)
    : null;
  const libraryRef = session?.authenticated && !session.mustChangePassword
    ? (filteredMember
      ? { kind: 'artist', source: filteredMember.source, id: filteredMember.id }
      : groupId
        ? { kind: 'artist', source: null, id: groupId }
        : libraryEntityReference('artist', profile || (artistId && { ...artist, id: artistId })))
    : null;
  const linkArtist = primaryArtist || profile;
  const refreshArtistIdentity = () => {
    invalidateArtistCatalog();
    window.dispatchEvent(new CustomEvent('flaretune:catalog-song-updated', { detail: { identityChanged: true } }));
    retryArtist();
  };
  const onArtistLinksSaved = libraryRef && linkArtist ? refreshArtistIdentity : undefined;
  const onGroupDissolved = (members) => {
    invalidateArtistCatalog();
    window.dispatchEvent(new CustomEvent('flaretune:catalog-song-updated', { detail: { identityChanged: true } }));
    const target = Array.isArray(members) && members[0];
    if (!target?.id) { onBack?.(); return; }
    const route = { id: target.id, name: target.name, source: target.source || undefined, view: 'overview' };
    useUIStore.getState().openArtistDrawer(route);
    syncBrowserHistory(formatPath({ type: 'artist', ...route }), { replace: true });
  };
  const { url: resolvedAvatar, onError: onAvatarError } = usePrivateMediaImage(displayAvatar);

  const firstPlayableSong = filteredSongs.find(isPlayableSong);
  const playbackOptions = {
    collectionKey,
    origin: artistId ? {
      kind: 'artist', id: profile?.canonicalArtistId || artistId, name: artistName,
      source: profile?.source || artistSource || undefined, coverUrl: displayAvatar,
    } : undefined,
  };
  const playArtistSong = (song, list = filteredSongs) => onPlaySong?.(song, list, playbackOptions);

  // 播放全部
  const handlePlayAll = () => {
    if (firstPlayableSong && onPlaySong) {
      playArtistSong(firstPlayableSong);
      showToast(t("已开始播放 {p0} 的全部歌曲", { p0: (artistName) }));
    }
  };

  // 随机播放
  const handleShuffleAll = (event) => {
    if (filteredSongs.length > 0) {
      playShuffledWithFeedback(filteredSongs, event, playbackOptions);
    }
  };

  // 全部添加至队尾
  const handleQueueAll = (event) => {
    if (filteredSongs.length > 0) {
      enqueueWithFeedback(filteredSongs, event, playbackOptions);
    }
  };

  // 全部加入歌单
  const handleAddAllToPlaylist = (event) => {
    if (filteredSongs.length > 0) {
      onAddToPlaylist?.(filteredSongs, event);
    }
  };

  const toggleSelectSong = (song) => {
    const id = String(song.id);
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const isArtistActive = Boolean(currentSong && playbackCollectionKey === collectionKey
    && filteredSongs.some(song => String(song.id) === String(currentSong.id)));
  const isCurrentArtistPlaying = isArtistActive && isPlaying;
  const handlePrimaryPlay = () => {
    if (isArtistActive) usePlayerStore.getState().togglePlay();
    else handlePlayAll();
  };

  const isScrolled = scrollTop > 240;
  const parallaxOffset = Math.round(scrollTop * 0.22);
  const heroContentOpacity = Math.max(0, 1 - scrollTop / 260).toFixed(3);
  const heroContentTranslateY = Math.round(-scrollTop * 0.18);

  const scrollToTop = () => {
    const scrollEl = containerRef.current?.closest('.collection-scroll') || window;
    if (scrollEl.scrollTo) {
      scrollEl.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  // =========================================================================
  // 二级视图 1: 全部歌曲列表页 (/artist/:name/songs) - 清爽白独立页面
  // =========================================================================
  if (currentSubView === 'songs') {
    return (
      <div ref={containerRef} className="app-page artist-detail-page !pt-0 !mt-0 relative min-h-screen pb-24 overflow-x-hidden">
        <div className="artist-subview-page">
          {/* 面包屑返回条 */}
          <div className="flex items-center justify-between mb-8">
            <PageBackButton onClick={() => navigateSubView('overview')} />
          </div>

          {/* 页面主标题与快捷控制栏 */}
          <div className="flex items-center justify-between gap-4 pb-6 mb-6 border-b border-[var(--line)]">
            <div className="flex items-center gap-4 min-w-0">
              <h1 className="text-3xl sm:text-4xl font-extrabold text-[var(--ink)] tracking-tight truncate">{t("歌曲")}</h1>
              {firstPlayableSong && (
                <div className="detail-icon-actions">
                  <button
                    type="button"
                    onClick={handlePrimaryPlay}
                    className="detail-circle-btn detail-circle-btn--primary"
                    title={isCurrentArtistPlaying ? t("暂停") : t("播放全部")}
                    aria-label={isCurrentArtistPlaying ? t("暂停") : t("播放全部")}
                  >
                    {isCurrentArtistPlaying ? <Pause size={20} fill="currentColor" /> : <Play size={20} fill="currentColor" className="ml-0.5" />}
                  </button>
                  <button
                    type="button"
                    onClick={handleShuffleAll}
                    className="detail-circle-btn detail-circle-btn--secondary"
                    title={t("随机播放")}
                    aria-label={t("随机播放")}
                  >
                    <Shuffle size={17} />
                  </button>
                </div>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-1">
              <ArtistSourceFilterButton
                sources={availableSources}
                value={activeSourceFilter}
                onChange={next => { setSelectedSource(next); setSelectedIds(new Set()); }}
                onHero={false}
              />
              <ArtistPhotoMenu
                key={`songs:${currentPhotoOwner || artistKey}`}
                artist={{ id: artistId, name: artistName }}
                session={session}
                libraryRef={libraryRef}
                linkArtist={linkArtist}
                group={groupRecord}
                artistAliases={artistAliases}
                onArtistLinksSaved={onArtistLinksSaved}
                onGroupSaved={refreshArtistIdentity}
                onGroupDissolved={onGroupDissolved}
                canManagePhotos={false}
                onHero={false}
                extraItems={[
                  filteredSongs.length > 0 && { key: 'play', label: t('播放全部'), icon: Play, onClick: handlePlayAll },
                  filteredSongs.length > 0 && { key: 'shuffle', label: t('随机播放'), icon: Shuffle, onClick: handleShuffleAll },
                  filteredSongs.length > 0 && { key: 'enqueue', label: t('加入播放队列'), icon: ListPlus, onClick: handleQueueAll },
                  filteredSongs.length > 0 && onAddToPlaylist && { key: 'playlist', label: t('加入歌单'), icon: FolderPlus, onClick: handleAddAllToPlaylist },
                  filteredSongs.length > 0 && {
                    key: 'select',
                    label: isSelecting ? t('退出多选') : t('多选管理'),
                    icon: CheckSquare,
                    onClick: () => { setIsSelecting((prev) => !prev); setSelectedIds(new Set()); },
                  },
                ]}
              />
            </div>
          </div>

          {isSelecting && (
            <BatchSongBar
              playbackOptions={playbackOptions}
              songs={filteredSongs}
              selectedIds={selectedIds}
              onToggleSelectAll={() => setSelectedIds(new Set(filteredSongs.map((s) => String(s.id))))}
              onClearSelection={() => setSelectedIds(new Set())}
              onExit={() => { setIsSelecting(false); setSelectedIds(new Set()); }}
              onAddToPlaylist={onAddToPlaylist}
            />
          )}

          {/* 全量歌曲列表 */}
          {sourceWarning}
          {filteredSongs.length > 0 && songFailure}
          {filteredSongs.length > 0 ? (
            <div className="full-song-grid">
              {filteredSongs.map((song) => (
                <TrackRow
                  key={song.id}
                  song={song}
                  preferAlbum
                  showTrackSource={showSourceLabels}
                  songs={filteredSongs}
                  currentSong={currentSong}
                  isPlaying={isPlaying}
                  selectable={isSelecting}
                  selected={selectedIds.has(String(song.id))}
                  onToggleSelect={toggleSelectSong}
                  playSong={playArtistSong}
                  isLiked={isSongLiked?.(song)}
                  onToggleLiked={onToggleLiked}
                  onInsertNext={onInsertNext}
                  onAddToPlaylist={onAddToPlaylist}
                />
              ))}
              {artistPage.hasMore && <button type="button" className="secondary-button col-span-full mx-auto mt-6 px-4 py-2" onClick={loadMoreArtistSongs} disabled={artistPage.loadingMore}>{artistPage.loadingMore ? t("加载中…") : t("加载更多")}</button>}
            </div>
          ) : songsStatus === 'loading' ? (
            <CatalogSkeleton type="songs" overview={false} trackGridClassName="full-song-grid" />
          ) : songsStatus === 'error' ? (
            songFailure
          ) : !partialSources && (
            <div className="theme-empty text-xs py-14 rounded-2xl border-0 bg-[var(--surface)] text-[var(--muted)] flex flex-col items-center justify-center gap-2 shadow-xs">
              <span>{activeSourceFilter !== 'all' ? t("该来源下暂无歌曲") : t("该歌手暂无可播放歌曲")}</span>
              {activeSourceFilter !== 'all' && <button type="button" className="app-section-link" onClick={() => setSelectedSource('all')}>{t("查看全部")}</button>}
            </div>
          )}
        </div>
      </div>
    );
  }

  // =========================================================================
  // 二级视图 2: 全部专辑网格页 (/artist/:name/albums) - 清爽白独立页面
  // =========================================================================
  if (currentSubView === 'albums') {
    return (
      <div ref={containerRef} className="app-page artist-detail-page !pt-0 !mt-0 relative min-h-screen pb-24 overflow-x-hidden">
        <div className="artist-subview-page">
          {/* 面包屑返回条 */}
          <div className="flex items-center justify-between mb-8">
            <PageBackButton onClick={() => navigateSubView('overview')} />
          </div>

          {/* 页面主标题 */}
          <div className="flex items-center justify-between gap-4 pb-8 mb-6 border-b border-[var(--line)]">
            <h1 className="text-3xl sm:text-4xl font-extrabold text-[var(--ink)] tracking-tight">{t("专辑")}</h1>
            <ArtistSourceFilterButton
              sources={availableSources}
              value={activeSourceFilter}
              onChange={setSelectedSource}
              onHero={false}
            />
          </div>

          {/* 全量专辑网格 */}
          {sourceWarning}
          {!artistId && songsStatus === 'error' ? songFailure : (!partialSources || filteredAlbums.length > 0) && <CatalogReadState resource={filteredAlbumResults} type="albums" emptyLabel={t('该歌手暂无收录专辑')}>
            <>
              <AlbumPreviewGrid albums={filteredAlbums} maxRows={Infinity} onOpen={openAlbum} showSource={showSourceLabels} />
              {filteredAlbumResults.hasMore && <button type="button" className="secondary-button mt-6 px-4 py-2" onClick={albumResults.loadMore} disabled={albumResults.loadingMore || albumResults.refreshing}>{albumResults.loadingMore ? t("加载中…") : t("加载更多")}</button>}
            </>
          </CatalogReadState>}
        </div>
      </div>
    );
  }

  // =========================================================================
  // 主视图: 歌手橱窗页 (/artist/:name) - 歌曲最多展示 20 首，专辑最多展示 10 张
  // =========================================================================
  const visibleSongs = filteredSongs.slice(0, 20);
  const visibleAlbums = filteredAlbums.slice(0, 10);

  return (
    <div ref={containerRef} className="app-page artist-detail-page !pt-0 !mt-0 relative min-h-screen pb-24 overflow-x-hidden">
      {/* 1. 顶部 Apple Music 风格吸顶毛玻璃导航条 (滚动超过 240px 时展开呈现 mini 控制台) */}
      <header
        className={`artist-sticky-bar ${isScrolled ? 'artist-sticky-bar--scrolled' : ''}`}
        aria-label={t("歌手页面导航")}
      >
        <PageBackButton onClick={onBack} onHero className="pointer-events-auto" />

        {/* 中间：迷你歌手信息 (仅滚动后淡入，点击可平滑置顶) */}
        <div
          onClick={scrollToTop}
          className={`pointer-events-auto flex items-center gap-2.5 transition-all duration-300 cursor-pointer select-none ${
            isScrolled ? 'opacity-100 translate-y-0 scale-100' : 'opacity-0 -translate-y-2 scale-95 pointer-events-none'
          }`}
          title={t("点击返回顶部")}
        >
          {resolvedAvatar && (
            <img
              src={resolvedAvatar}
              onError={onAvatarError}
              alt=""
              className="w-7 h-7 rounded-full object-cover shadow-xs border border-white/30"
            />
          )}
          <span className="text-sm font-bold text-[var(--ink)] truncate max-w-[200px] sm:max-w-[320px]">
            {artistName}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {/* 迷你播放控制钮仅在滚动后出现。 */}
          <div
            aria-hidden={!isScrolled || undefined}
            inert={!isScrolled ? '' : undefined}
            className={`pointer-events-auto flex items-center gap-2 transition-all duration-300 ${
              isScrolled ? 'opacity-100 scale-100' : 'opacity-0 scale-90 pointer-events-none'
            }`}
          >
            <button
              type="button"
              onClick={handlePrimaryPlay}
              disabled={!firstPlayableSong}
              className="w-8 h-8 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-strong)] text-white flex items-center justify-center shadow-md hover:scale-105 active:scale-95 transition-transform cursor-pointer disabled:opacity-40"
              title={isCurrentArtistPlaying ? t("暂停") : t("播放全部")}
              aria-label={isCurrentArtistPlaying ? t("暂停") : t("播放全部")}
            >
              {isCurrentArtistPlaying ? (
                <Pause size={14} fill="currentColor" />
              ) : (
                <Play size={14} fill="currentColor" className="ml-0.5" />
              )}
            </button>
          </div>
          <ArtistSourceFilterButton
            sources={availableSources}
            value={activeSourceFilter}
            onChange={setSelectedSource}
            onHero={!isScrolled}
          />
          <ArtistPhotoMenu
            key={currentPhotoOwner || artistKey}
            artist={{ id: photoArtistId, name: artistName }}
            session={session}
            libraryRef={libraryRef}
            linkArtist={linkArtist}
            group={groupRecord}
            artistAliases={artistAliases}
            onArtistLinksSaved={onArtistLinksSaved}
            onGroupSaved={refreshArtistIdentity}
            onGroupDissolved={onGroupDissolved}
            canManagePhotos={canManagePhotos}
            onHero={!isScrolled}
            extraItems={[
              filteredSongs.length > 0 && { key: 'play', label: t('播放全部'), icon: Play, onClick: handlePlayAll },
              filteredSongs.length > 0 && { key: 'shuffle', label: t('随机播放'), icon: Shuffle, onClick: handleShuffleAll },
              filteredSongs.length > 0 && { key: 'enqueue', label: t('加入播放队列'), icon: ListPlus, onClick: handleQueueAll },
              filteredSongs.length > 0 && onAddToPlaylist && { key: 'playlist', label: t('加入歌单'), icon: FolderPlus, onClick: handleAddAllToPlaylist },
            ]}
            onSaved={value => {
              if (photoOwner.current !== currentPhotoOwner) return;
              const photos = value.photos || [];
              photoReadVersion.current += 1;
              publishArtistPhotoUpdate(artistName, photos, photoArtistId);
              setArtistPhoto({ owner: currentPhotoOwner, photo: photos[0] || null });
              setIsPhotoLoading(false);
            }}
          />
        </div>
      </header>

      {/* 2. Apple Music 全宽沉浸式写真巨幕 (顶格无白缝、微视差下沉、平滑消融底) */}
      <section
        aria-label={t("歌手视觉大图")}
        className="relative w-full h-[460px] sm:h-[520px] md:h-[560px] -mt-[58px] overflow-hidden select-none z-0"
      >
        {resolvedAvatar ? (
          <div
            className="absolute inset-0 w-full h-full will-change-transform"
            style={{
              transform: `translate3d(0, ${parallaxOffset}px, 0)`,
            }}
          >
            {/* 写真两侧镜像延展相邻边缘，主体保持原比例与清晰度。 */}
            <div className="artist-hero-photo-row absolute inset-0 overflow-hidden">
              <div className="artist-hero-edge" aria-hidden="true">
                <img src={resolvedAvatar} onError={onAvatarError} alt="" />
              </div>
              <img src={resolvedAvatar} onError={onAvatarError} alt={artistName} className="artist-hero-main-photo" />
              <div className="artist-hero-edge" aria-hidden="true">
                <img src={resolvedAvatar} onError={onAvatarError} alt="" />
              </div>
            </div>
          </div>
        ) : (
          <div className="absolute inset-0 bg-neutral-900" />
        )}

        {/* 顶部微弱暗角：保证未滚动时的返回按钮随时高对比度可读 */}
        <div className="absolute inset-x-0 top-0 h-24 bg-gradient-to-b from-black/35 via-black/10 to-transparent pointer-events-none z-10" />

        {/* 底部自然环境消融羽化：精准融入当前主题的 --page 底色，彻底告别死黑与脏色断层 */}
        <div className="absolute inset-x-0 bottom-0 h-44 sm:h-56 artist-hero-bottom-fade pointer-events-none z-10" />

        {/* 居中艺人名与核心控制器 (悬浮在海报底部，随滚动优雅淡出) */}
        <div
          className="absolute inset-x-0 bottom-6 sm:bottom-10 z-20 flex flex-col items-center justify-center text-center px-4 will-change-transform pointer-events-auto"
          style={{
            transform: `translate3d(0, ${heroContentTranslateY}px, 0)`,
            opacity: heroContentOpacity,
            pointerEvents: isScrolled ? 'none' : 'auto',
          }}
        >
          <h1 className="text-3xl sm:text-5xl md:text-6xl font-black tracking-tight text-white drop-shadow-[0_4px_24px_rgba(0,0,0,0.85)] mb-6">
            {artistName}
          </h1>

          {profile && (sources.length > 0 || otherNames.length > 0) && (
            <div className="-mt-3 mb-5 flex max-w-full flex-col items-center gap-1 text-sm font-medium text-white/85 drop-shadow-md">
              {sources.length > 0 && (
                <p className="max-w-full truncate" title={sources.join(' · ')}>{sources.join(' · ')}</p>
              )}
              {otherNames.length > 0 && (
                <p className="max-w-full truncate" title={t('别名：{p0}', { p0: otherNames.join(' / ') })}>
                  {t('别名：{p0}', { p0: otherNames.join(' / ') })}
                </p>
              )}
            </div>
          )}
          {/* 仅保留高频双圆钮：大播放 + 小随机，其余收进右上角三点菜单 */}
          <div className="flex items-center gap-3.5">
            <button
              type="button"
              onClick={handlePrimaryPlay}
              disabled={!firstPlayableSong}
              className="w-[60px] h-[60px] sm:w-16 sm:h-16 shrink-0 rounded-full bg-white text-neutral-950 flex items-center justify-center shadow-[0_8px_30px_rgba(0,0,0,0.35)] hover:scale-[1.08] active:scale-95 transition-transform cursor-pointer disabled:opacity-40"
              title={isCurrentArtistPlaying ? t("暂停") : t("播放全部")}
              aria-label={isCurrentArtistPlaying ? t("暂停") : t("播放全部")}
            >
              {isCurrentArtistPlaying ? (
                <Pause size={24} fill="currentColor" />
              ) : (
                <Play size={24} fill="currentColor" className="ml-1" />
              )}
            </button>

            <button
              type="button"
              onClick={handleShuffleAll}
              disabled={filteredSongs.length === 0}
              className="w-11 h-11 rounded-full bg-white/20 hover:bg-white/35 text-white backdrop-blur-xl border border-white/25 flex items-center justify-center shadow-lg hover:scale-[1.08] active:scale-95 transition-all cursor-pointer disabled:opacity-30"
              title={t("随机播放")}
              aria-label={t("随机播放")}
            >
              <Shuffle size={18} />
            </button>
          </div>
        </div>
      </section>

      {/* 3. 下方内容主体 (清爽通透，在当前主题背景上舒展呈现，不再有死黑长条挤压) */}
      <div className="relative z-20 w-full mx-auto px-6 sm:px-10 lg:px-12 space-y-12 pt-6">
        {sourceWarning}
        {/* 歌曲预览按列排列，超过 20 首可进入完整列表。 */}
        <section aria-labelledby="artist-tracks-title" className="space-y-4">
          <div className="flex items-center justify-between pb-1">
            <SectionHeading id="artist-tracks-title" title={t("歌曲")}
              className="text-xl sm:text-2xl font-bold text-[var(--ink)] tracking-tight"
              onViewAll={hasPreviewOverflow({ renderedCount: visibleSongs.length,
                visibleCount: visibleSongs.length, totalCount: artistPage.total || filteredSongs.length,
                hasMore: artistPage.hasMore, scrollOverflow: songScrollOverflow,
              }) ? () => navigateSubView('songs') : null} />
          </div>

          {visibleSongs.length > 0 && songFailure}
          {visibleSongs.length > 0 ? (
            <SongColumnShelf key={`${artistName}:${activeSourceFilter}`} label={t("歌曲")} onOverflowChange={setSongScrollOverflow}>
              {visibleSongs.map((song) => (
                <TrackRow
                  key={song.id}
                  song={song}
                  preferAlbum
                  showTrackSource={showSourceLabels}
                  songs={filteredSongs}
                  currentSong={currentSong}
                  isPlaying={isPlaying}
                  playSong={playArtistSong}
                  isLiked={isSongLiked?.(song)}
                  onToggleLiked={onToggleLiked}
                  onInsertNext={onInsertNext}
                  onAddToPlaylist={onAddToPlaylist}
                />
              ))}
            </SongColumnShelf>
          ) : songsStatus === 'loading' ? (
            <CatalogSkeleton type="songs" />
          ) : songsStatus === 'error' ? (
            songFailure
          ) : !partialSources && (
            <div className="theme-empty text-xs py-14 rounded-2xl border-0 bg-[var(--surface)] text-[var(--muted)] flex flex-col items-center justify-center gap-2 shadow-xs">
              <span>{activeSourceFilter !== 'all' ? t("该来源下暂无歌曲") : t("该歌手暂无可播放歌曲")}</span>
              {activeSourceFilter !== 'all' && <button type="button" className="app-section-link" onClick={() => setSelectedSource('all')}>{t("查看全部")}</button>}
            </div>
          )}
        </section>

        {/* 专辑预览最多两排，标题可进入完整列表。 */}
        {(filteredAlbums.length > 0 || albumResults.status === 'loading' || albumResults.status === 'error') && (
          <section aria-labelledby="artist-albums-title" className="space-y-4 pt-2">
            <div className="flex items-center justify-between pb-1">
              <SectionHeading id="artist-albums-title" title={t("专辑")}
                className="text-xl sm:text-2xl font-bold text-[var(--ink)] tracking-tight"
                onViewAll={hasPreviewOverflow({ renderedCount: visibleAlbums.length,
                  visibleCount: albumVisibleCount, totalCount: filteredAlbumResults.total ?? filteredAlbums.length,
                  hasMore: filteredAlbumResults.hasMore,
                }) ? () => navigateSubView('albums') : null} />
            </div>

            <CatalogReadState resource={filteredAlbumResults} type="albums" overview>
              <AlbumPreviewGrid albums={visibleAlbums} onOpen={openAlbum} onVisibleCountChange={setAlbumVisibleCount} showSource={showSourceLabels} />
            </CatalogReadState>
          </section>
        )}
      </div>
    </div>
  );
}
