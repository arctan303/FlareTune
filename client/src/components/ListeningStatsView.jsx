import React from 'react';
import { Play, RefreshCw } from 'lucide-react';
import { formatPlayCount, localizeUnknownArtist, t } from '../i18n/index.js';
import { hydrateSong } from '../utils.js';
import { deriveTopArtists } from '../utils/topArtists.js';
import { usePlayStatsStore } from '../store/usePlayStatsStore.js';
import { useUIStore } from '../store/useUIStore.js';
import { formatPath, syncBrowserHistory } from '../utils/navigation.js';
import PageBackButton from './PageBackButton.jsx';
import TrackRow from './TrackRow.jsx';
import LazyImage from './LazyImage.jsx';
import CatalogSkeleton from './catalog/CatalogSkeleton.jsx';

export default function ListeningStatsView({
  initialTab = 'songs',
  onBack,
  songsMap,
  likedSongIdSet = new Set(),
  currentSong,
  isPlaying,
  playSong,
  onToggleLiked,
  onInsertNext,
  onAddToPlaylist,
}) {
  const [activeTab, setActiveTab] = React.useState(initialTab === 'artists' ? 'artists' : 'songs');
  const ownerSubject = usePlayStatsStore((state) => state.ownerSubject);
  const identityReady = usePlayStatsStore((state) => state.identityReady);
  const topSongs = usePlayStatsStore((state) => state.topSongs);
  const [loadState, setLoadState] = React.useState({ subject: null, status: 'loading', hasLoaded: false });
  const requestVersion = React.useRef(0);

  React.useEffect(() => {
    setActiveTab(initialTab === 'artists' ? 'artists' : 'songs');
  }, [initialTab]);

  const refresh = React.useCallback(async () => {
    const version = ++requestVersion.current;
    setLoadState((previous) => ({
      subject: ownerSubject,
      status: 'loading',
      hasLoaded: previous.subject === ownerSubject && previous.hasLoaded,
    }));
    const result = await usePlayStatsStore.getState().refreshRemoteStats(50, { requireDetailView: true });
    if (version === requestVersion.current) {
      setLoadState((previous) => ({
        subject: ownerSubject,
        status: result.ok ? 'ready' : 'error',
        hasLoaded: result.ok || (previous.subject === ownerSubject && previous.hasLoaded),
      }));
    }
  }, [ownerSubject]);

  React.useEffect(() => {
    if (!ownerSubject || !identityReady) return undefined;
    usePlayStatsStore.getState().setDetailViewActive(true);
    void refresh();
    return () => {
      requestVersion.current += 1;
      usePlayStatsStore.getState().setDetailViewActive(false);
    };
  }, [ownerSubject, identityReady, refresh]);

  const songs = React.useMemo(() => topSongs.map((song) => {
    const mapped = songsMap instanceof Map
      ? songsMap.get(String(song.id)) || songsMap.get(Number(song.id)) || {}
      : songsMap?.[song.id] || {};
    return hydrateSong({ ...mapped, ...song });
  }).filter((song) => song?.title), [songsMap, topSongs]);

  const artists = React.useMemo(() => deriveTopArtists(songs).slice(0, 30), [songs]);
  const totalPlays = React.useMemo(
    () => songs.reduce((sum, song) => sum + (Number(song.play_count) || 0), 0),
    [songs],
  );

  const status = identityReady && loadState.subject === ownerSubject ? loadState.status : 'loading';
  const hasLoaded = identityReady && loadState.subject === ownerSubject && loadState.hasLoaded;

  const selectTab = (tab) => {
    setActiveTab(tab);
    syncBrowserHistory(formatPath({ type: 'page', page: 'stats', tab }), { replace: true });
  };

  return (
    <div className="app-page stats-page pb-24">
      <PageBackButton className="mb-4" onClick={onBack} />
      <header className="discover-subpage-header">
        <div>
          <h1 className="text-3xl sm:text-4xl font-bold text-[var(--ink)]">{t('收听统计')}</h1>
          {hasLoaded && totalPlays > 0 && (
            <p className="text-sm text-[var(--muted)] mt-1">
              {t('共 {p0} 次播放', { p0: totalPlays })}
            </p>
          )}
        </div>
        <div className="discover-subpage-header__actions">
          {activeTab === 'songs' && songs.length > 0 && (
            <button
              type="button"
              className="app-section-link"
              onClick={() => playSong(songs[0], songs)}
            >
              <Play size={14} fill="currentColor" aria-hidden="true" />
              <span>{t('播放全部')}</span>
            </button>
          )}
          <button
            type="button"
            className="secondary-button px-3 py-2 text-xs font-medium inline-flex items-center gap-1.5"
            onClick={refresh}
            disabled={status === 'loading' || !ownerSubject || !identityReady}
          >
            <RefreshCw size={14} className={status === 'loading' && hasLoaded ? 'animate-spin' : ''} aria-hidden="true" />
            <span>{status === 'loading' && hasLoaded ? t('刷新中…') : t('刷新')}</span>
          </button>
        </div>
      </header>

      <div className="discover-pills mb-6" role="tablist" aria-label={t('收听统计分类')}>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'songs'}
          className={`discover-pill ${activeTab === 'songs' ? 'is-active' : ''}`}
          onClick={() => selectTab('songs')}
        >
          <span>{t('歌曲')}</span>
          {hasLoaded && songs.length > 0 && <span className="discover-pill__count">{songs.length}</span>}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'artists'}
          className={`discover-pill ${activeTab === 'artists' ? 'is-active' : ''}`}
          onClick={() => selectTab('artists')}
        >
          <span>{t('歌手')}</span>
          {hasLoaded && artists.length > 0 && <span className="discover-pill__count">{artists.length}</span>}
        </button>
      </div>

      {status === 'error' && (
        <p role="alert" className="mb-4 text-sm text-[var(--muted)]">{t('播放统计加载失败，请刷新重试。')}</p>
      )}

      {status === 'loading' && !hasLoaded ? (
        <CatalogSkeleton type={activeTab === 'artists' ? 'artists' : 'songs'} overview={false} />
      ) : hasLoaded && activeTab === 'songs' ? (
        songs.length === 0 ? (
          <p className="text-sm text-[var(--muted)]">{t('还没有常听单曲')}</p>
        ) : (
          <div className="home-track-grid">
            {songs.map((song, index) => (
              <TrackRow
                key={song.id}
                song={song}
                songs={songs}
                leadingRank={index + 1}
                showPlayCount
                showDuration={false}
                currentSong={currentSong}
                isPlaying={isPlaying}
                playSong={playSong}
                isLiked={likedSongIdSet.has(String(song.id))}
                onToggleLiked={onToggleLiked}
                onInsertNext={onInsertNext}
                onAddToPlaylist={onAddToPlaylist}
              />
            ))}
          </div>
        )
      ) : hasLoaded && activeTab === 'artists' ? (
        artists.length === 0 ? (
          <p className="text-sm text-[var(--muted)]">{t('还没有常听歌手')}</p>
        ) : (
          <ol className="stats-artist-list">
            {artists.map((artist, index) => (
              <li key={artist.id || artist.name}>
                <button
                  type="button"
                  className="stats-artist-row"
                  onClick={() => useUIStore.getState().openArtistDrawer(artist)}
                >
                  <span className="stats-artist-row__rank" aria-hidden="true">{index + 1}</span>
                  <span className="stats-artist-row__avatar">
                    <LazyImage
                      src={artist.photoUrl || artist.coverUrl || '/placeholder-album.svg'}
                      fallback="/placeholder-album.svg"
                      alt=""
                    />
                  </span>
                  <span className="stats-artist-row__name">{localizeUnknownArtist(artist.name)}</span>
                  <span className="stats-artist-row__count">{formatPlayCount(artist.playCount || 0)}</span>
                </button>
              </li>
            ))}
          </ol>
        )
      ) : null}
    </div>
  );
}
