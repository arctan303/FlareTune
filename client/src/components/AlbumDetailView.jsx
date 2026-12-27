import { useMusicSourcesRevision } from '../hooks/useMusicSourcesRevision.js';
import { getMusicSourcesRevision } from '../services/musicSources.js';
import { sourceLabel } from '../utils/catalogIdentity.js';
import { artistFromSong, isExternalEntity } from '../utils/musicSource.js';
import { t } from '../i18n/index.js';
import React from 'react';
import { CheckSquare, FolderPlus, ListPlus, Pause, Play, Shuffle, UserRound } from 'lucide-react';
import { readAlbum, peekCachedAlbum } from '../services/catalogRead.js';
import { useSourceAvailabilityRevision } from '../services/sourceAvailability.js';
import { enqueueWithFeedback, playShuffledWithFeedback } from '../services/playerActions.js';
import { usePlayerStore } from '../store/usePlayerStore.js';
import { useUIStore } from '../store/useUIStore.js';
import { useShowSourceBadges } from '../store/sourceBadgePreference.js';
import CollectionDetailSkeleton from './catalog/CollectionDetailSkeleton.jsx';
import LazyImage from './LazyImage.jsx';
import TrackRow from './TrackRow.jsx';
import BatchSongBar from './catalog/BatchSongBar.jsx';
import CollectionDetailPage from './catalog/CollectionDetailPage.jsx';
import ActionCircleButton from './catalog/ActionCircleButton.jsx';
import PageBackButton from './PageBackButton.jsx';
import { isPlayableSong, resolveCoverUrl } from '../utils.js';
import { libraryEntityReference } from '../personalLibrary.js';
import CatalogDetailMenu from './ArtistMoreMenu.jsx';

export default function AlbumDetailView({ id, onBack, currentSong, isPlaying, onPlaySong, onInsertNext, onAddToPlaylist, onToggleLiked, isSongLiked }) {
  const session = useUIStore(state => state.authSession);
  const showSourceBadges = useShowSourceBadges();
  const playbackCollectionKey = usePlayerStore(state => state.playbackCollectionKey);
  const sourceRevision = useMusicSourcesRevision();
  // 订阅源可用性变化，确保下方 firstPlayableSong 与「播放全部」入口在源开关后立即重算。
  useSourceAvailabilityRevision();
  const isExternalAlbum = isExternalEntity(id);
  const albumRevision = isExternalAlbum ? sourceRevision : 0;
  const cachedAlbum = peekCachedAlbum(id);
  const [retry, setRetry] = React.useState(0);
  const [isSelecting, setIsSelecting] = React.useState(false);
  const [selectedIds, setSelectedIds] = React.useState(() => new Set());
  const [state, setState] = React.useState(() => ({ id, sourceRevision: albumRevision, status: cachedAlbum ? 'ready' : 'loading', album: cachedAlbum, reveal: false }));

  React.useEffect(() => {
    setIsSelecting(false);
    setSelectedIds(new Set());
  }, [id]);

  React.useEffect(() => {
    const controller = new AbortController();
    const cached = peekCachedAlbum(id);
    setState(previous => {
      const available = cached || (previous.id === id && previous.sourceRevision === albumRevision ? previous.album : null);
      return { id, sourceRevision: albumRevision, status: available ? 'ready' : 'loading', album: available, refreshing: Boolean(available), reveal: false };
    });
    readAlbum(id, controller.signal)
      .then((album) => { if (!controller.signal.aborted && (!isExternalAlbum || albumRevision === getMusicSourcesRevision())) setState({ id, sourceRevision: albumRevision, status: 'ready', album, reveal: !cached }); })
      .catch((error) => { if (!controller.signal.aborted && error.name !== 'AbortError' && (!isExternalAlbum || albumRevision === getMusicSourcesRevision())) setState(previous => ({
        ...previous, id, sourceRevision: albumRevision, status: previous.album ? 'ready' : 'error', refreshing: false, error: true, reveal: false,
      })); });
    return () => controller.abort();
  }, [id, retry, albumRevision]);

  const current = state.id === id && state.sourceRevision === albumRevision ? state : { status: cachedAlbum ? 'ready' : 'loading', album: cachedAlbum, reveal: false };
  const album = current.status === 'ready' ? current.album : null;
  const canonicalAlbumId = album?.id || id;
  const collectionKey = `album:${canonicalAlbumId}`;
  const libraryRef = session?.authenticated && !session.mustChangePassword
    ? libraryEntityReference('album', { ...album, id: canonicalAlbumId }) : null;
  const menuKey = `${session?.user?.accountId || ''}:${collectionKey}`;
  const songs = React.useMemo(() => {
    if (!album) return [];
    return (album.songs || []).map((song) => song.cover_url || song.coverUrl
      ? song
      : { ...song, cover_url: album.coverUrl });
  }, [album]);

  const artistTarget = React.useMemo(() => {
    if (!album?.artist) return null;
    // A compilation's artist is independent of the first track's performers.
    return artistFromSong({ artist: album.artist, artistId: album.artistId, source: album.source,
      cover_url: resolveCoverUrl(album.coverUrl) });
  }, [album]);

  if (current.status === 'loading') return <CollectionDetailSkeleton onBack={onBack} />;
  if (current.status === 'error' || !album) return <div className="app-page state-panel" role="alert">
    <div className="detail-page-topbar mb-4"><PageBackButton onClick={onBack} />
      {libraryRef && <CatalogDetailMenu key={menuKey} session={session} libraryRef={libraryRef} />}</div>
    <p>{t('专辑暂时无法打开。')}</p><button type="button" className="consumer-secondary-btn" onClick={() => setRetry(value => value + 1)}>{t('重试')}</button>
  </div>;

  const firstPlayableSong = songs.find(isPlayableSong);
  const isAlbumActive = Boolean(currentSong && playbackCollectionKey === collectionKey
    && songs.some(song => String(song.id) === String(currentSong.id)));
  const isAlbumPlaying = isAlbumActive && isPlaying;

  const playbackOptions = {
    collectionKey,
    origin: album && canonicalAlbumId ? {
      kind: 'album', id: canonicalAlbumId, title: album.title, artist: album.artist,
      source: album.source, coverUrl: resolveCoverUrl(album.coverUrl),
    } : undefined,
  };
  const playAlbumSong = (selected, list = songs) => onPlaySong?.(selected, list, playbackOptions);

  const handlePlayAll = () => { if (firstPlayableSong) playAlbumSong(firstPlayableSong); };

  const handlePrimaryPlay = () => {
    if (isAlbumActive) {
      usePlayerStore.getState().togglePlay();
      return;
    }
    handlePlayAll();
  };

  const handleShuffle = (event) => {
    playShuffledWithFeedback(songs, event, playbackOptions);
  };

  const toggleSelect = (song) => {
    const key = String(song.id);
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const openArtist = () => {
    if (!artistTarget) return;
    useUIStore.getState().openArtistDrawer(artistTarget);
  };

  return (
    <CollectionDetailPage
      className={current.reveal ? 'catalog-results' : ''}
      kind={t("专辑")}
      title={album.title}
      subtitle={artistTarget ? (
        <button type="button" onClick={openArtist} className="hover:text-[var(--accent)] hover:underline transition-colors cursor-pointer">
          {album.artist}
        </button>
      ) : album.artist}
      meta={[showSourceBadges ? sourceLabel(album.source) : '', album.year, t('{p0} 首歌曲', { p0: songs.length })].filter(Boolean).join(' · ')}
      onBack={onBack}
      topRight={
        <>
          {songs.length > 0 && (
            <ActionCircleButton
              icon={CheckSquare}
              label={isSelecting ? t('退出多选') : t('多选')}
              active={isSelecting}
              pressed={isSelecting}
              onClick={() => { setIsSelecting((prev) => !prev); setSelectedIds(new Set()); }}
            />
          )}
          <CatalogDetailMenu key={menuKey} session={session} libraryRef={libraryRef}
            extraItems={[
              firstPlayableSong && { key: 'play', label: isAlbumPlaying ? t('暂停') : t('播放全部'), icon: isAlbumPlaying ? Pause : Play, onClick: handlePrimaryPlay },
              firstPlayableSong && { key: 'shuffle', label: t('随机播放'), icon: Shuffle, onClick: handleShuffle },
              songs.length > 0 && {
                key: 'select',
                label: isSelecting ? t('退出多选') : t('多选'),
                icon: CheckSquare,
                onClick: () => { setIsSelecting((prev) => !prev); setSelectedIds(new Set()); },
              },
              songs.length > 0 && { key: 'enqueue', label: t('加入播放队列'), icon: ListPlus, onClick: (e) => enqueueWithFeedback(songs, e, playbackOptions) },
              songs.length > 0 && onAddToPlaylist && { key: 'playlist', label: t('加入歌单'), icon: FolderPlus, onClick: (e) => onAddToPlaylist(songs, e) },
              artistTarget && { key: 'artist', label: t('查看歌手'), icon: UserRound, onClick: openArtist },
            ]}
          />
        </>
      }
      cover={<LazyImage src={resolveCoverUrl(album.coverUrl)} fallback="/placeholder-album.svg" alt={t("{p0} 专辑封面", { p0: (album.title) })} className="h-full w-full object-cover" />}
      actions={firstPlayableSong && (
        <>
          <button
            type="button"
            className="detail-circle-btn detail-circle-btn--primary"
            onClick={handlePrimaryPlay}
            title={isAlbumPlaying ? t("暂停") : t("播放全部")}
            aria-label={isAlbumPlaying ? t("暂停") : t("播放全部")}
          >
            {isAlbumPlaying ? <Pause size={21} fill="currentColor" aria-hidden="true" /> : <Play size={21} fill="currentColor" className="ml-0.5" aria-hidden="true" />}
          </button>
          <button
            type="button"
            className="detail-circle-btn detail-circle-btn--secondary"
            onClick={handleShuffle}
            title={t("随机播放")}
            aria-label={t("随机播放")}
          >
            <Shuffle size={17} aria-hidden="true" />
          </button>
        </>
      )}
    >
      {current.refreshing && <p role="status" className="mb-4 text-sm text-[var(--muted)]">{t('刷新中…')}</p>}
      {current.error && <div className="app-inline-notice mb-4" role="alert"><span>{t("专辑暂时无法打开。")}</span><button type="button" className="consumer-secondary-btn" onClick={() => setRetry(value => value + 1)}>{t('重试')}</button></div>}
      {album.sourceWarnings?.length > 0 && (
        <div role="status" className="app-inline-notice mb-4">
          <span>{t('部分音源暂不可用。')}</span>
          <button type="button" className="app-section-link" onClick={() => setRetry(value => value + 1)}>{t('重试')}</button>
        </div>
      )}
      {isSelecting && (
        <BatchSongBar
          playbackOptions={playbackOptions}
          songs={songs}
          selectedIds={selectedIds}
          onToggleSelectAll={() => setSelectedIds(new Set(songs.map((s) => String(s.id))))}
          onClearSelection={() => setSelectedIds(new Set())}
          onExit={() => { setIsSelecting(false); setSelectedIds(new Set()); }}
          onAddToPlaylist={onAddToPlaylist}
        />
      )}
      {songs.length > 0 ? (
        <div className="track-list track-list--detail">
          {songs.map((song, index) => (
            <TrackRow
              key={song.id}
              song={song}
              songs={songs}
              index={index}
              variant="detail"
              hideAlbum
              showTrackSource={false}
              currentSong={currentSong}
              isPlaying={isPlaying}
              playSong={playAlbumSong}
              isLiked={isSongLiked(song)}
              onToggleLiked={onToggleLiked}
              onInsertNext={onInsertNext}
              onAddToPlaylist={onAddToPlaylist}
              selectable={isSelecting}
              selected={selectedIds.has(String(song.id))}
              onToggleSelect={toggleSelect}
            />
          ))}
        </div>
      ) : <div className="theme-empty py-12">{t("暂无可播放歌曲")}</div>}
    </CollectionDetailPage>
  );
}
