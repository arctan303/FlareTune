import React from 'react';
import { Play } from 'lucide-react';
import { formatPlayCount, localizeUnknownArtist, t } from '../i18n/index.js';
import { hydrateSong, resolveCoverUrl } from '../utils.js';
import { deriveTopArtists } from '../utils/topArtists.js';
import { usePlayStatsStore } from '../store/usePlayStatsStore.js';
import { useUIStore } from '../store/useUIStore.js';
import { formatPath, syncBrowserHistory } from '../utils/navigation.js';
import TrackRow from './TrackRow.jsx';
import LazyImage from './LazyImage.jsx';
import CollectionDetailPage from './catalog/CollectionDetailPage.jsx';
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
  const totalPlays = usePlayStatsStore((state) => state.totalPlays);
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
  const status = identityReady && loadState.subject === ownerSubject ? loadState.status : 'loading';
  const hasLoaded = identityReady && loadState.subject === ownerSubject && loadState.hasLoaded;

  const selectTab = (tab) => {
    setActiveTab(tab);
    syncBrowserHistory(formatPath({ type: 'page', page: 'stats', tab }), { replace: true });
  };

  const leadCover = resolveCoverUrl(songs[0]?.cover_url) || '/placeholder-album.svg';
  const tabsBar = (
    <div className="discover-pills" role="tablist" aria-label={t('收听统计分类')}>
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
  );

  return (
    <CollectionDetailPage
      className="stats-page"
      title={t('收听统计')}
      meta={hasLoaded && totalPlays > 0 ? t('共 {p0} 次播放', { p0: totalPlays }) : undefined}
      onBack={onBack}
      cover={(
        <LazyImage
          src={leadCover}
          fallback="/placeholder-album.svg"
          alt={t('收听统计')}
          className="h-full w-full object-cover"
        />
      )}
      actions={activeTab === 'songs' && songs.length > 0 ? (
        <button
          type="button"
          className="detail-circle-btn detail-circle-btn--primary"
          onClick={() => playSong(songs[0], songs)}
          title={t('播放全部')}
          aria-label={t('播放全部')}
        >
          <Play size={21} fill="currentColor" className="ml-0.5" aria-hidden="true" />
        </button>
      ) : null}
      mainHeader={tabsBar}
    >
      {status === 'error' && (
        <div className="app-inline-notice mb-4">
          <span role="alert">{t('播放统计加载失败，请刷新重试。')}</span>
          <button type="button" className="app-section-link" onClick={refresh}>{t('重试')}</button>
        </div>
      )}

      {status === 'loading' && !hasLoaded ? (
        <CatalogSkeleton type={activeTab === 'artists' ? 'artists' : 'songs'} overview={false} trackGridClassName="track-list track-list--detail full-song-list" />
      ) : hasLoaded && activeTab === 'songs' ? (
        songs.length === 0 ? (
          <p className="text-sm text-[var(--muted)]">{t('还没有常听单曲')}</p>
        ) : (
          <div className="track-list track-list--detail full-song-list">
            {songs.map((song, index) => (
              <TrackRow
                key={song.id}
                song={song}
                songs={songs}
                index={index}
                variant="detail"
                showPlayCount
                showDuration={false}
                currentSong={currentSong}
                isPlaying={isPlaying}
                playSong={playSong}
                playContext="feed"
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
                  <span className="stats-artist-row__rank" aria-hidden="true">{String(index + 1).padStart(2, '0')}</span>
                  <span className="stats-artist-row__avatar">
                    <LazyImage
                      src={resolveCoverUrl(artist.coverUrl) || '/placeholder-album.svg'}
                      fallback="/placeholder-album.svg"
                      alt=""
                      className="h-full w-full object-cover"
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
    </CollectionDetailPage>
  );
}
