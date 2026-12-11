import { formatPlayCount, localizeUnknownArtist, localizeUnknownTitle, t } from '../i18n/index.js';
import React from 'react';
import { ArrowRight, ChevronRight, Pause, Play, RefreshCw } from 'lucide-react';
import LazyImage from './LazyImage.jsx';
import HistoryCoverStack from './HistoryCoverStack.jsx';
import TrackRow from './TrackRow.jsx';
import SectionHeading from './catalog/SectionHeading.jsx';
import SongColumnShelf from './catalog/SongColumnShelf.jsx';
import CatalogSkeleton from './catalog/CatalogSkeleton.jsx';
import HorizontalScrollButtons from './catalog/HorizontalScrollButtons.jsx';
import { horizontalScrollState, moveHorizontalScroll } from './catalog/horizontalScroll.js';
import { CONTENT_SHELF_WIDTH, CONTENT_SHELF_GAP } from './catalog/songColumnLayout.js';
import { hydrateSong, isPlayableSong } from '../utils.js';
import { getPlaylistCoverUrls } from '../utils/playlistCover.js';
import { usePlayerStore } from '../store/usePlayerStore.js';
import { usePlayHistoryStore, formatRelativeTime } from '../store/usePlayHistoryStore.js';
import { useCatalogPage } from '../hooks/useCatalogPage.js';
import { CatalogRefreshStatus } from './catalog/CatalogReadState.jsx';
import { useUIStore } from '../store/useUIStore.js';
import { loadRecentSearchEntities } from '../utils/searchHistory.js';
import { playFromDiscovery } from '../services/playerActions.js';
import editorialArtBg from '../assets/editorial-art-bg.jpg';

function shuffleList(list, offset = 1) {
  const result = [...list];
  for (let i = result.length - 1; i > 0; i--) {
    const j = (i * 7 + offset * 11) % (i + 1);
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

function HomeCardShelf({ children, title, label = title, className = '', viewportClassName = '', pageStep = 'overlap', style }) {
  const viewportRef = React.useRef(null);
  const [canScroll, setCanScroll] = React.useState({ left: false, right: false });
  const itemCount = React.Children.count(children);

  const updateScroll = React.useCallback(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const { left, right } = horizontalScrollState(viewport);
    const focusedArrow = viewport.ownerDocument.activeElement;
    if (focusedArrow?.parentElement === viewport.parentElement
      && ((!left && focusedArrow.classList.contains('song-column-shelf__arrow--left'))
        || (!right && focusedArrow.classList.contains('song-column-shelf__arrow--right')))) {
      viewport.focus({ preventScroll: true });
    }
    setCanScroll((previous) => {
      return previous.left === left && previous.right === right ? previous : { left, right };
    });
  }, []);

  React.useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return undefined;
    updateScroll();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(updateScroll);
    observer?.observe(viewport);
    return () => observer?.disconnect();
  }, [itemCount, updateScroll]);

  const move = (direction) => {
    const viewport = viewportRef.current;
    const card = viewport?.firstElementChild;
    if (!card) return;
    const gap = parseFloat(getComputedStyle(viewport).columnGap) || 0;
    const pitch = card.getBoundingClientRect().width + gap;
    if (!pitch) return;
    const visibleCols = Math.max(1, Math.round((viewport.clientWidth + gap) / pitch));
    const stepCols = pageStep === 'full' ? visibleCols : Math.max(1, visibleCols - 1);
    moveHorizontalScroll(viewport, direction * stepCols, pitch);
  };

  return (
    <div className={`editorial-grid ${className}`.trim()} style={style}>
      <div
        ref={viewportRef}
        className={`editorial-grid__viewport ${viewportClassName}`}
        onScroll={updateScroll}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget || event.altKey || event.ctrlKey || event.metaKey) return;
          if (event.key === 'ArrowLeft' && canScroll.left) {
            event.preventDefault();
            move(-1);
          } else if (event.key === 'ArrowRight' && canScroll.right) {
            event.preventDefault();
            move(1);
          }
        }}
        tabIndex={canScroll.left || canScroll.right ? 0 : -1}
        role="region"
        aria-label={title}
      >
        {children}
      </div>
      <HorizontalScrollButtons canScroll={canScroll} onMove={move} label={label} />
    </div>
  );
}

export default function HomeOverview({
  active = true,
  playlists = [],
  songsMap = {},
  favoritePlaylist,
  favoriteDetail,
  likedSongs = [],
  randomSongs = [],
  recommendationLoading = false,
  recommendationRefreshing = false,
  recommendationCoolingDown = false,
  recommendationError = null,
  onRetryRecommendations,
  resolvedTopSongs = [],
  currentSong,
  isPlaying,
  playSong,
  openPlaylist,
  onOpenHistory,
  onOpenStats,
  onOpenQueue,
  onOpenAllSongs,
  onOpenArtist,
  likedSongIdSet = new Set(),
  toggleLikedWithFeedback,
  insertNextWithFeedback,
  openAddToPlaylist,
  accountStatus,
  accountError,
  onRetryAccount,
}) {
  const togglePlay = usePlayerStore((s) => s.togglePlay);
  const queue = usePlayerStore((s) => s.playlist);
  const history = usePlayHistoryStore((s) => s.history);
  const artistHistory = usePlayHistoryStore((s) => s.artistHistory);
  const collectionHistory = usePlayHistoryStore((s) => s.collectionHistory);
  const accountId = useUIStore((s) => s.authSession?.user?.accountId || null);
  const isAuthenticated = useUIStore((s) => Boolean(s.authSession?.authenticated));
  const [libraryOverflow, setLibraryOverflow] = React.useState(false);

  const librarySongs = useCatalogPage('songs', {
    language: 'all',
    sort: 'recently_added',
    allowAll: true,
    limit: 16,
    enabled: isAuthenticated && active,
    retainWhileDisabled: true,
    recoverable: true,
  });

  // 主打歌单（我的收藏）
  const leadPlaylist = React.useMemo(
    () => (favoritePlaylist ? { ...favoritePlaylist, source: 'member' } : playlists[0] || null),
    [favoritePlaylist, playlists],
  );
  const leadPlaylistSongs = React.useMemo(() => {
    const rawList = favoriteDetail?.songs || likedSongs || [];
    return rawList.map(hydrateSong).filter(Boolean);
  }, [favoriteDetail?.songs, likedSongs]);

  const leadPlaylistTitle = React.useMemo(() => {
    if (!leadPlaylist) return '我的收藏';
    if (leadPlaylist.kind === 'favorite' || ['我的收藏', '我喜欢'].includes(leadPlaylist.name)) {
      return '我的收藏';
    }
    return leadPlaylist.name || '我的收藏';
  }, [leadPlaylist]);
  const localizedLeadPlaylistTitle = leadPlaylistTitle === '我的收藏' ? t('我的收藏') : leadPlaylistTitle;
  const leadPlaylistCover = getPlaylistCoverUrls({ ...leadPlaylist, songs: leadPlaylistSongs }, songsMap)[0];

  const leadPlaylistCovers = React.useMemo(() => {
    const urls = [];
    const seen = new Set();
    const addCover = (url) => {
      if (url && typeof url === 'string' && url !== '/placeholder-album.svg' && !url.includes('placeholder') && !seen.has(url)) {
        seen.add(url);
        urls.push(url);
      }
    };
    for (const song of leadPlaylistSongs) { addCover(song?.cover_url); if (urls.length >= 10) break; }
    if (urls.length < 8) { for (const song of resolvedTopSongs) { addCover(song?.cover_url); if (urls.length >= 10) break; } }
    if (urls.length < 8) { for (const song of randomSongs) { addCover(song?.cover_url); if (urls.length >= 10) break; } }
    const preview = leadPlaylist?.previewCovers || leadPlaylist?.preview_covers;
    if (Array.isArray(preview)) { for (const url of preview) { addCover(url); if (urls.length >= 10) break; } }
    return urls;
  }, [leadPlaylistSongs, leadPlaylist, resolvedTopSongs, randomSongs]);

  const marqueeRows = React.useMemo(() => {
    if (leadPlaylistCovers.length < 3) return null;
    const pool = leadPlaylistCovers.slice(0, 10);
    let base = [...pool];
    while (base.length < 6) base = base.concat(pool);
    return {
      row1: shuffleList(base, 3).slice(0, 6),
      row2: shuffleList(base, 7).slice(0, 6),
    };
  }, [leadPlaylistCovers]);

  const isLeadPlaylistActive = Boolean(currentSong && leadPlaylistSongs.some((s) => String(s.id) === String(currentSong?.id)));
  const isLeadPlaylistPlaying = isLeadPlaylistActive && isPlaying;

  const handleLeadPlaylistPlay = (e) => {
    e.stopPropagation();
    if (!leadPlaylist) return;
    if (isLeadPlaylistActive) {
      togglePlay();
      return;
    }
    if (leadPlaylistSongs.length > 0) {
      playSong(leadPlaylistSongs[0], leadPlaylistSongs);
    } else {
      openPlaylist(leadPlaylist);
    }
  };

  // 随机推荐单曲（最多 16 首，对齐 Android Random picks）
  const randomPickSongs = React.useMemo(
    () => randomSongs.map(hydrateSong).filter(isPlayableSong).slice(0, 16),
    [randomSongs],
  );

  // 继续收听混合格（对齐 Android：最多 27 项，交错穿插歌曲、最多 5 个歌单和 4 个歌手）
  const continueItems = React.useMemo(() => {
    const MAX_CONTINUE_ITEMS = 27;
    const seenSongs = new Set();
    const songCards = [];
    const pushSong = (rawSong) => {
      const song = hydrateSong(rawSong);
      if (!isPlayableSong(song)) return false;
      const key = `song:${song.id}`;
      if (seenSongs.has(key)) return false;
      seenSongs.add(key);
      songCards.push({ kind: 'song', key, title: localizeUnknownTitle(song.title), cover: song.cover_url, song });
      return true;
    };

    const recentSearchSongs = loadRecentSearchEntities(accountId)
      .filter((entity) => entity.type === 'song')
      .map((entity) => entity.song || entity);

    const songPools = [
      history.slice(0, 8),
      leadPlaylistSongs.slice(0, 6),
      resolvedTopSongs.slice(0, 6),
      recentSearchSongs.slice(0, 4),
      history.slice(8),
      resolvedTopSongs.slice(6),
      leadPlaylistSongs.slice(6),
      librarySongs.items,
    ];
    for (const pool of songPools) {
      for (const song of (pool || [])) {
        if (songCards.length >= MAX_CONTINUE_ITEMS) break;
        pushSong(song);
      }
      if (songCards.length >= MAX_CONTINUE_ITEMS) break;
    }

    // 补充近期打开的自定义歌单（最多 5 个）
    const customPlaylists = (playlists || []).filter((pl) => pl.kind !== 'favorite');
    const recentPlaylists = [
      ...(collectionHistory || []).filter((item) => item.kind === 'playlist'),
      ...customPlaylists,
    ];
    const seenPlaylists = new Set();
    const playlistCards = [];
    for (const pl of recentPlaylists) {
      if (playlistCards.length >= 5) break;
      const matched = customPlaylists.find((entry) => String(entry.id) === String(pl.id));
      if (!matched) continue;
      const key = `playlist:${matched.id}`;
      if (seenPlaylists.has(key)) continue;
      seenPlaylists.add(key);
      playlistCards.push({
        kind: 'playlist',
        key,
        title: matched.name || t('歌单'),
        cover: getPlaylistCoverUrls(matched, songsMap)[0],
        playlist: matched,
      });
    }

    // 补充近期访问歌手（最多 4 个）
    const seenArtists = new Set();
    const artistCards = [];
    for (const artist of (artistHistory || [])) {
      if (artistCards.length >= 4) break;
      const key = `artist:${artist.id || artist.name}`;
      if (seenArtists.has(key)) continue;
      seenArtists.add(key);
      artistCards.push({
        kind: 'artist',
        key,
        title: localizeUnknownArtist(artist.name),
        cover: artist.coverUrl || '/placeholder-album.svg',
        artist,
      });
    }

    // 按 Android 节奏穿插：2 首歌 -> 1 歌单 -> 1 首歌 -> 1 歌手
    const items = [];
    let s = 0;
    let p = 0;
    let a = 0;
    while (items.length < MAX_CONTINUE_ITEMS && (s < songCards.length || p < playlistCards.length || a < artistCards.length)) {
      for (let i = 0; i < 2; i += 1) {
        if (items.length < MAX_CONTINUE_ITEMS && s < songCards.length) items.push(songCards[s++]);
      }
      if (items.length < MAX_CONTINUE_ITEMS && p < playlistCards.length) items.push(playlistCards[p++]);
      if (items.length < MAX_CONTINUE_ITEMS && s < songCards.length) items.push(songCards[s++]);
      if (items.length < MAX_CONTINUE_ITEMS && a < artistCards.length) items.push(artistCards[a++]);
    }

    return items;
  }, [accountId, artistHistory, collectionHistory, history, leadPlaylistSongs, librarySongs.items, playlists, resolvedTopSongs, songsMap]);

  const continueSongs = React.useMemo(
    () => continueItems.filter((item) => item.kind === 'song').map((item) => item.song),
    [continueItems],
  );

  const topSong = resolvedTopSongs[0] || null;
  const totalPlayCount = React.useMemo(
    () => resolvedTopSongs.reduce((sum, item) => sum + (Number(item.play_count) || 0), 0),
    [resolvedTopSongs],
  );
  const pickFanoutCovers = (list) => {
    const picked = [];
    const seen = new Set();
    for (const song of list || []) {
      const url = song?.cover_url;
      if (url && url !== '/placeholder-album.svg' && !url.includes('placeholder') && !seen.has(url)) {
        seen.add(url);
        picked.push(song);
      }
      if (picked.length >= 3) break;
    }
    return picked;
  };
  const queueFanoutSongs = React.useMemo(() => {
    const ordered = currentSong ? [currentSong, ...(queue || [])] : (queue || []);
    return pickFanoutCovers(ordered.map(hydrateSong).filter(Boolean));
  }, [currentSong, queue]);
  const statsFanoutSongs = React.useMemo(
    () => pickFanoutCovers(resolvedTopSongs),
    [resolvedTopSongs],
  );
  const queueCover = currentSong?.cover_url || queue[0]?.cover_url || null;

  return (
    <div className="app-page home-overview pb-24">
      <header className="app-page-heading">
        <h1>{t('主页')}</h1>
      </header>

      {/* 1. 4 张快捷大卡：我的收藏 / 播放队列 / 播放历史 / 收听统计 */}
      <HomeCardShelf
        title={t('精选内容，横向滚动查看更多')}
        label={t('精选卡片')}
        style={{ '--editorial-card-width': `${CONTENT_SHELF_WIDTH}px`, '--editorial-gap': `${CONTENT_SHELF_GAP}px` }}
      >
        {/* 卡片 1：我的收藏 */}
        <button
          type="button"
          className={`editorial-card editorial-card--library ${isLeadPlaylistPlaying ? 'is-playing' : ''}`}
          onClick={(event) => leadPlaylist && openPlaylist(leadPlaylist, event)}
          data-playlist-id={leadPlaylist?.id}
          disabled={!leadPlaylist}
        >
          {marqueeRows ? (
            <div className="editorial-card__marquee" aria-hidden="true">
              <div className="editorial-card__marquee-track">
                <div className="editorial-card__marquee-row editorial-card__marquee-row--left">
                  {marqueeRows.row1.map((url, idx) => (
                    <div key={`mq1-${idx}-${url}`} className="editorial-card__marquee-item">
                      <LazyImage src={url} fallback="/placeholder-album.svg" alt="" />
                    </div>
                  ))}
                </div>
                <div className="editorial-card__marquee-row editorial-card__marquee-row--right">
                  {marqueeRows.row2.map((url, idx) => (
                    <div key={`mq2-${idx}-${url}`} className="editorial-card__marquee-item">
                      <LazyImage src={url} fallback="/placeholder-album.svg" alt="" />
                    </div>
                  ))}
                </div>
              </div>
              <span className="editorial-card__scrim editorial-card__scrim--marquee" />
            </div>
          ) : (
            <>
              <div className="editorial-card__art-backdrop" aria-hidden="true">
                <img src={editorialArtBg} alt="" />
              </div>
              {leadPlaylistCover && leadPlaylistCover !== '/placeholder-album.svg' ? (
                <LazyImage src={leadPlaylistCover} fallback="/placeholder-album.svg" alt="" className="editorial-card__image" />
              ) : null}
              <span className="editorial-card__scrim" />
            </>
          )}
          <span className="editorial-card__copy">
            <strong>{localizedLeadPlaylistTitle}</strong>
            <span>
              {leadPlaylistSongs.length > 0
                ? t('{p0} 首歌曲', { p0: leadPlaylistSongs.length })
                : (leadPlaylist ? t('{p0} 首歌曲', { p0: leadPlaylist.songCount || 0 }) : t('曲库准备好后会出现在这里'))}
            </span>
          </span>
          {leadPlaylist && (
            <span
              className={`editorial-card__play ${isLeadPlaylistPlaying ? 'is-active' : ''}`}
              role="button"
              aria-label={`${isLeadPlaylistPlaying ? t('暂停') : t('播放')} ${localizedLeadPlaylistTitle}`}
              onClick={handleLeadPlaylistPlay}
            >
              {isLeadPlaylistPlaying ? (
                <Pause size={18} fill="currentColor" aria-hidden="true" />
              ) : (
                <Play size={18} fill="currentColor" aria-hidden="true" />
              )}
            </span>
          )}
        </button>

        {/* 卡片 2：播放队列 */}
        <button
          type="button"
          className="editorial-card editorial-card--song editorial-card--quick"
          onClick={onOpenQueue}
          aria-label={t('打开播放队列')}
        >
          {queueFanoutSongs.length >= 2 ? (
            <>
              <div className="editorial-card__art-backdrop" aria-hidden="true">
                <img src={editorialArtBg} alt="" />
              </div>
              <div className="editorial-card__ambient-blur" aria-hidden="true">
                <LazyImage src={queueFanoutSongs[0].cover_url} fallback="/placeholder-album.svg" alt="" />
              </div>
              <span className="editorial-card__scrim editorial-card__scrim--ambient" />
              <div className="editorial-card__fanout-container" aria-hidden="true">
                {queueFanoutSongs.map((song, idx) => (
                  <div key={`qfan-${song.id || idx}`} className="editorial-card__fanout-card">
                    <LazyImage src={song.cover_url || '/placeholder-album.svg'} fallback="/placeholder-album.svg" alt="" />
                  </div>
                ))}
              </div>
            </>
          ) : (
            <>
              <div className="editorial-card__art-backdrop" aria-hidden="true">
                <img src={editorialArtBg} alt="" />
              </div>
              {queueCover && queueCover !== '/placeholder-album.svg' ? (
                <LazyImage src={queueCover} fallback="/placeholder-album.svg" alt="" className="editorial-card__image" />
              ) : null}
              <span className="editorial-card__scrim" />
            </>
          )}
          <span className="editorial-card__copy">
            <strong>{t('播放队列')}</strong>
            <span>
              {currentSong
                ? `${localizeUnknownTitle(currentSong.title)} · ${t('{p0} 首歌曲', { p0: queue.length })}`
                : queue.length > 0
                  ? t('{p0} 首歌曲', { p0: queue.length })
                  : t('列表是空的')}
            </span>
          </span>
          <span className="editorial-card__play" aria-hidden="true"><ArrowRight size={19} strokeWidth={2.3} /></span>
        </button>

        {/* 卡片 3：播放历史 */}
        <button
          type="button"
          className={`editorial-card editorial-card--history ${history.length ? 'has-history' : 'is-empty'}`}
          onClick={onOpenHistory}
          aria-label={t('打开播放历史，共 {p0} 首记录', { p0: history.length })}
        >
          <HistoryCoverStack history={history} />
          <span className="editorial-card__scrim editorial-card__scrim--history" />
          <span className="editorial-card__copy">
            <strong>{t('播放历史')}</strong>
            <span>
              {history.length > 0
                ? t('{p0} 首歌曲 · {p1}听过', { p0: history.length, p1: formatRelativeTime(history[0].playedAt) })
                : t('播放过的歌曲会出现在这里')}
            </span>
          </span>
          <span className="editorial-card__play" aria-hidden="true"><ArrowRight size={19} strokeWidth={2.3} /></span>
        </button>

        {/* 卡片 4：收听统计 */}
        <button
          type="button"
          className="editorial-card editorial-card--song editorial-card--quick"
          onClick={onOpenStats}
          aria-label={t('打开收听统计')}
        >
          {statsFanoutSongs.length >= 2 ? (
            <>
              <div className="editorial-card__art-backdrop" aria-hidden="true">
                <img src={editorialArtBg} alt="" />
              </div>
              <div className="editorial-card__ambient-blur" aria-hidden="true">
                <LazyImage src={statsFanoutSongs[0].cover_url} fallback="/placeholder-album.svg" alt="" />
              </div>
              <span className="editorial-card__scrim editorial-card__scrim--ambient" />
              <div className="editorial-card__fanout-container" aria-hidden="true">
                {statsFanoutSongs.map((song, idx) => (
                  <div key={`sfan-${song.id || idx}`} className="editorial-card__fanout-card">
                    <LazyImage src={song.cover_url || '/placeholder-album.svg'} fallback="/placeholder-album.svg" alt="" />
                  </div>
                ))}
              </div>
            </>
          ) : (
            <>
              <div className="editorial-card__art-backdrop" aria-hidden="true">
                <img src={editorialArtBg} alt="" />
              </div>
              {topSong?.cover_url && topSong.cover_url !== '/placeholder-album.svg' ? (
                <LazyImage src={topSong.cover_url} fallback="/placeholder-album.svg" alt="" className="editorial-card__image" />
              ) : null}
              <span className="editorial-card__scrim" />
            </>
          )}
          <span className="editorial-card__copy">
            <strong>{t('收听统计')}</strong>
            <span>
              {topSong
                ? `${localizeUnknownTitle(topSong.title)} · ${formatPlayCount(totalPlayCount || topSong.play_count || 1)}`
                : t('暂无收听统计')}
            </span>
          </span>
          <span className="editorial-card__play" aria-hidden="true"><ArrowRight size={19} strokeWidth={2.3} /></span>
        </button>
      </HomeCardShelf>

      {accountStatus === 'error' && (
        <div className="app-inline-notice" role="alert">
          <span>{accountError?.message || t('个人歌单暂时不可用。')}</span>
          <button type="button" className="app-section-link" onClick={onRetryAccount}>{t('重试')}</button>
        </div>
      )}

      {/* 2. 继续收听 */}
      {continueItems.length > 0 && (
        <section className="app-content-section" aria-labelledby="home-continue-title">
          <div className="app-section-heading">
            <SectionHeading
              id="home-continue-title"
              title={t('继续收听')}
              className="text-[clamp(22px,2vw,27px)] font-bold text-[var(--ink)]"
            />
          </div>
          <HomeCardShelf
            title={t('继续收听')}
            className="continue-listening-shelf"
            viewportClassName="continue-listening-grid"
            pageStep="full"
          >
            {continueItems.map((item) => {
              const active = item.kind === 'song' && String(currentSong?.id) === String(item.song.id);
              return (
                <button
                  key={item.key}
                  type="button"
                  className={`continue-tile ${active ? 'is-active' : ''}`}
                  onClick={(event) => {
                    if (item.kind === 'song') {
                      playSong(item.song, continueSongs);
                    } else if (item.kind === 'playlist') {
                      openPlaylist(item.playlist, event);
                    } else if (item.kind === 'artist') {
                      onOpenArtist?.(item.artist);
                    }
                  }}
                >
                  <LazyImage
                    src={item.cover || '/placeholder-album.svg'}
                    fallback="/placeholder-album.svg"
                    alt=""
                    className="continue-tile__image"
                  />
                  <span className="continue-tile__scrim" aria-hidden="true" />
                  <span className="continue-tile__label">
                    <span className="truncate">{item.title}</span>
                    {item.kind !== 'song' && <ChevronRight size={14} className="shrink-0 opacity-85" aria-hidden="true" />}
                  </span>
                </button>
              );
            })}
          </HomeCardShelf>
        </section>
      )}

      {/* 3. 随机推荐 */}
      <section className="app-content-section" aria-labelledby="home-random-title" aria-busy={recommendationLoading || recommendationRefreshing}>
        <div className="app-section-heading">
          <SectionHeading
            id="home-random-title"
            title={t('随机推荐')}
            className="text-[clamp(22px,2vw,27px)] font-bold text-[var(--ink)]"
          />
          <button
            type="button"
            className="app-section-icon-btn"
            onClick={onRetryRecommendations}
            disabled={recommendationLoading || recommendationRefreshing || recommendationCoolingDown}
            aria-label={recommendationRefreshing ? t('正在更新推荐…') : t('换一批')}
            title={recommendationRefreshing ? t('正在更新推荐…') : t('换一批')}
          >
            <RefreshCw size={19} strokeWidth={2.1} className={recommendationRefreshing ? 'animate-spin' : ''} aria-hidden="true" />
          </button>
        </div>
        {recommendationError && (
          <div className="app-inline-notice mb-4" role="alert">
            <span>{t(recommendationError)}</span>
            <button type="button" className="app-section-link" onClick={onRetryRecommendations} disabled={recommendationRefreshing}>{t('重试')}</button>
          </div>
        )}
        {recommendationLoading && !randomPickSongs.length ? (
          <CatalogSkeleton type="songs" overview />
        ) : randomPickSongs.length > 0 ? (
          <SongColumnShelf label={t('随机推荐')}>
            {randomPickSongs.map((song) => (
              <TrackRow
                key={`random-${song.id}`}
                song={song}
                songs={randomPickSongs}
                showPlayCount={false}
                currentSong={currentSong}
                isPlaying={isPlaying}
                playSong={playSong}
                isLiked={likedSongIdSet.has(String(song.id))}
                onToggleLiked={toggleLikedWithFeedback}
                onInsertNext={insertNextWithFeedback}
                onAddToPlaylist={(selectedSong, event) => openAddToPlaylist(selectedSong, event)}
              />
            ))}
          </SongColumnShelf>
        ) : !recommendationError && (
          <p className="text-sm text-[var(--muted)]">{t('暂无可播放歌曲')}</p>
        )}
      </section>

      {/* 4. 来自你的曲库 */}
      <section className="app-content-section" aria-labelledby="home-library-songs-title" aria-busy={librarySongs.status === 'loading'}>
        <div className="app-section-heading">
          <SectionHeading
            id="home-library-songs-title"
            title={t('来自你的曲库')}
            className="text-[clamp(22px,2vw,27px)] font-bold text-[var(--ink)]"
            onViewAll={librarySongs.hasMore || libraryOverflow ? onOpenAllSongs : null}
          />
          {librarySongs.items.length > 0 && (
            <button
              type="button"
              className="app-section-icon-btn"
              onClick={() => playSong(librarySongs.items[0], librarySongs.items)}
              aria-label={t('播放全部')}
              title={t('播放全部')}
            >
              <Play size={18} fill="currentColor" className="ml-0.5" aria-hidden="true" />
            </button>
          )}
        </div>
        {librarySongs.status === 'ready' && <CatalogRefreshStatus resource={librarySongs} type="songs" />}
        {librarySongs.status === 'loading' ? (
          <CatalogSkeleton type="songs" overview />
        ) : librarySongs.status === 'error' ? (
          <div className="app-inline-notice" role="alert">
            <span>{t('{p0}加载失败', { p0: t('歌曲') })}</span>
            <button type="button" className="app-section-link" onClick={librarySongs.retry}>{t('重试')}</button>
          </div>
        ) : librarySongs.items.length > 0 ? (
          <SongColumnShelf label={t('来自你的曲库')} onOverflowChange={setLibraryOverflow}>
            {librarySongs.items.map((song) => (
              <TrackRow
                key={`lib-${song.id}`}
                song={song}
                songs={librarySongs.items}
                showPlayCount={false}
                currentSong={currentSong}
                isPlaying={isPlaying}
                playSong={(selected) => playFromDiscovery(selected, librarySongs.items)}
                isLiked={likedSongIdSet.has(String(song.id))}
                onToggleLiked={toggleLikedWithFeedback}
                onInsertNext={insertNextWithFeedback}
                onAddToPlaylist={(selectedSong, event) => openAddToPlaylist(selectedSong, event)}
              />
            ))}
          </SongColumnShelf>
        ) : (
          <p className="text-sm text-[var(--muted)]">{t('暂无{p0}', { p0: t('歌曲') })}</p>
        )}
      </section>
    </div>
  );
}
