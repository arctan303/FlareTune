import { localizeUnknownArtist, localizeUnknownTitle, t, useLocale } from '../i18n/index.js';
import React from 'react';
import { CheckSquare, Disc3, ListMusic, Play, RotateCcw, Trash2 } from 'lucide-react';
import { usePlayerStore } from '../store/usePlayerStore.js';
import { usePlayHistoryStore, formatRelativeTime } from '../store/usePlayHistoryStore.js';
import { usePlayStatsStore } from '../store/usePlayStatsStore.js';
import { showToast, useUIStore } from '../store/useUIStore.js';
import { formatPath, syncBrowserHistory } from '../utils/navigation.js';
import { playFromDiscovery } from '../services/playerActions.js';
import { hydrateSong, isPlayableSong, resolveCoverUrl } from '../utils.js';
import { useSourceAvailabilityRevision } from '../services/sourceAvailability.js';
import { listHasMixedSources } from '../utils/musicSource.js';
import LazyImage from './LazyImage.jsx';
import TrackRow from './TrackRow.jsx';
import CollectionDetailPage from './catalog/CollectionDetailPage.jsx';
import CatalogSkeleton from './catalog/CatalogSkeleton.jsx';
import BatchSongBar from './catalog/BatchSongBar.jsx';
import ActionCircleButton from './catalog/ActionCircleButton.jsx';

const TABS = [
  { key: 'songs', label: '歌曲' },
  { key: 'artists', label: '歌手' },
  { key: 'collections', label: '专辑·歌单' },
  { key: 'queues', label: '历史队列' },
];

export default function PlayHistoryView({
  onBack,
  likedSongIdSet = new Set(),
  onToggleLiked,
  onInsertNext,
  onAddToPlaylist,
  onOpenPlaylist,
}) {
  useLocale();
  const [activeTab, setActiveTab] = React.useState('songs');
  const [isSelecting, setIsSelecting] = React.useState(false);
  const [selectedIds, setSelectedIds] = React.useState(() => new Set());

  const subject = usePlayHistoryStore((state) => state.subject);
  const revision = usePlayHistoryStore((state) => state.revision);
  const loading = usePlayHistoryStore((state) => state.historyLoading);
  const saving = usePlayHistoryStore((state) => state.historySaving);
  const failed = usePlayHistoryStore((state) => state.historyError);
  const history = usePlayHistoryStore((state) => state.history);
  const artistHistory = usePlayHistoryStore((state) => state.artistHistory || []);
  const collectionHistory = usePlayHistoryStore((state) => state.collectionHistory || []);
  const pastQueues = usePlayHistoryStore((state) => state.pastQueues || []);
  const removeSong = usePlayHistoryStore((state) => state.removeSong);
  const removeSongs = usePlayHistoryStore((state) => state.removeSongs);
  const clearHistory = usePlayHistoryStore((state) => state.clearHistory);
  const removeArtist = usePlayHistoryStore((state) => state.removeArtist);
  const clearArtistHistory = usePlayHistoryStore((state) => state.clearArtistHistory);
  const removeCollection = usePlayHistoryStore((state) => state.removeCollection);
  const clearCollectionHistory = usePlayHistoryStore((state) => state.clearCollectionHistory);
  const removePastQueue = usePlayHistoryStore((state) => state.removePastQueue);
  const clearPastQueues = usePlayHistoryStore((state) => state.clearPastQueues);

  const currentSong = usePlayerStore((state) => state.currentSong);
  const isPlaying = usePlayerStore((state) => state.isPlaying);
  const currentQueue = usePlayerStore((state) => state.playlist);
  const playSong = usePlayerStore((state) => state.playSong);

  React.useEffect(() => {
    setIsSelecting(false);
    setSelectedIds(new Set());
  }, [activeTab, subject]);

  React.useEffect(() => {
    if (!subject) return;
    let active = true;
    const stats = usePlayStatsStore.getState();
    const pending = stats.ownerSubject === subject && stats.pendingQueue.length > 0;
    const flush = pending ? stats.flushQueue() : Promise.resolve();
    void flush.then(() => {
      const state = usePlayHistoryStore.getState();
      if (active && state.subject === subject) {
        void state.refreshHistory({ force: !pending || state.historyError,
          revision: usePlayStatsStore.getState().historyRevision });
      }
    });
    return () => { active = false; };
  }, [subject]);

  const mutate = async (action, success = t('已从播放历史移除')) => {
    if (saving || revision === null) return false;
    const result = await action();
    if (result.retired || subject !== usePlayHistoryStore.getState().subject) return false;
    showToast(result.ok ? success
      : result.conflict ? t('播放历史已更新，请核对后重试。') : t('请求没有完成，请稍后重试。'));
    return Boolean(result.ok);
  };

  const hydratedSongs = React.useMemo(
    () => history.map(hydrateSong).filter(Boolean),
    [history],
  );

  const historyHasMixedSources = React.useMemo(
    () => listHasMixedSources(hydratedSongs),
    [hydratedSongs],
  );
  const sourceAvailabilityRevision = useSourceAvailabilityRevision();
  const playableSongs = React.useMemo(() => hydratedSongs.filter(isPlayableSong), [hydratedSongs, sourceAvailabilityRevision]);
  const showEmpty = !loading && !failed;
  const tabCounts = {
    songs: hydratedSongs.length,
    artists: artistHistory.length,
    collections: collectionHistory.length,
    queues: pastQueues.length,
  };

  const toggleSelect = (song) => {
    const id = String(song.id);
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleClearCurrentTab = () => {
    if (tabCounts[activeTab] === 0) return;
    const message = activeTab === 'songs'
      ? t('确定要清空歌曲播放历史吗？')
      : activeTab === 'artists'
        ? t('确定要清空歌手播放历史吗？')
        : activeTab === 'collections'
          ? t('确定要清空专辑与歌单历史吗？')
          : t('确定要清空历史队列记录吗？');
    if (typeof window !== 'undefined' && !window.confirm(message)) return;

    if (activeTab === 'songs') {
      void mutate(clearHistory, t('已清空播放历史'));
    } else if (activeTab === 'artists') {
      void mutate(clearArtistHistory, t('已清空歌手历史'));
    } else if (activeTab === 'collections') {
      void mutate(clearCollectionHistory, t('已清空合集历史'));
    } else {
      clearPastQueues();
      showToast(t('已清空历史队列'));
    }
  };

  const handleRestoreQueue = (snapshot) => {
    const songs = (snapshot.songs || []).map(hydrateSong).filter(isPlayableSong);
    if (!songs.length) {
      showToast(t('该历史队列中暂无可播放歌曲'));
      return;
    }
    const target = songs.find((item) => String(item.id) === String(snapshot.currentSongId)) || songs[0];
    playSong(target, songs);
    showToast(t('已恢复播放队列（{p0} 首）', { p0: songs.length }));
  };

  const handleOpenCollection = (entry) => {
    if (entry.kind === 'album') {
      syncBrowserHistory(formatPath({ type: 'album', id: entry.id }));
      return;
    }
    if (onOpenPlaylist) {
      onOpenPlaylist({ id: entry.id, name: entry.title, source: 'member', kind: entry.playlistKind });
    } else {
      syncBrowserHistory(formatPath({ type: 'playlist', id: entry.id }));
    }
  };

  const leadCover = resolveCoverUrl(
    activeTab === 'artists' ? artistHistory[0]?.coverUrl
      : activeTab === 'collections' ? collectionHistory[0]?.coverUrl
        : hydratedSongs[0]?.cover_url,
  ) || '/placeholder-album.svg';

  const tabsHeader = (
    <div className="discover-pills" role="tablist" aria-label={t('播放历史分类')}>
      {TABS.map((tab) => {
        const active = activeTab === tab.key;
        const count = tabCounts[tab.key];
        return (
          <button
            key={tab.key}
            type="button"
            role="tab"
            aria-selected={active}
            className={`discover-pill ${active ? 'is-active' : ''}`}
            onClick={() => setActiveTab(tab.key)}
          >
            <span>{t(tab.label)}</span>
            {count > 0 && <span className="discover-pill__count">{count}</span>}
          </button>
        );
      })}
    </div>
  );

  const topbarActions = (activeTab === 'songs' && hydratedSongs.length > 0) || tabCounts[activeTab] > 0 ? (
    <>
      {activeTab === 'songs' && hydratedSongs.length > 0 && (
        <ActionCircleButton
          icon={CheckSquare}
          label={isSelecting ? t('退出多选') : t('多选')}
          active={isSelecting}
          pressed={isSelecting}
          onClick={() => {
            setIsSelecting((prev) => !prev);
            setSelectedIds(new Set());
          }}
        />
      )}
      {tabCounts[activeTab] > 0 && (
        <button type="button" className="play-history-page__clear" onClick={handleClearCurrentTab}
          disabled={activeTab !== 'queues' && (saving || revision === null)}>
          <Trash2 size={14} aria-hidden="true" />
          <span>{t('清空历史')}</span>
        </button>
      )}
    </>
  ) : null;

  return (
    <CollectionDetailPage
      className="play-history-page"
      title={t('播放历史')}
      meta={tabCounts[activeTab] > 0 ? t('共 {p0} 项', { p0: tabCounts[activeTab] }) : undefined}
      onBack={onBack}
      topRight={topbarActions}
      cover={(
        <LazyImage
          src={leadCover}
          fallback="/placeholder-album.svg"
          alt={t('播放历史')}
          className="h-full w-full object-cover"
        />
      )}
      actions={activeTab === 'songs' && hydratedSongs.length > 0 ? (
        <button
          type="button"
          className="detail-circle-btn detail-circle-btn--primary"
          disabled={playableSongs.length === 0}
          onClick={() => playSong(playableSongs[0], playableSongs)}
          title={t('播放全部')}
          aria-label={t('播放全部')}
        >
          <Play size={21} fill="currentColor" className="ml-0.5" aria-hidden="true" />
        </button>
      ) : null}
      mainHeader={tabsHeader}
    >
      {activeTab !== 'queues' && loading && !tabCounts[activeTab] && (
        <CatalogSkeleton
          type={activeTab === 'artists' ? 'artists' : activeTab === 'collections' ? 'albums' : 'songs'}
          overview={false}
          trackGridClassName="track-list track-list--detail full-song-list"
        />
      )}
      {activeTab !== 'queues' && failed && !loading && (
        <p className="mb-4" role="status">
          {t('播放历史同步失败')}
          <button type="button" className="app-section-link ml-2" disabled={loading || saving}
            onClick={() => void usePlayHistoryStore.getState().refreshHistory({ force: true, rebuild: true })}>
            {t('重试')}
          </button>
        </p>
      )}

      {/* Tab 1: 歌曲 */}
      {activeTab === 'songs' && (
        <>
          {isSelecting && (
            <BatchSongBar
              songs={hydratedSongs}
              selectedIds={selectedIds}
              onToggleSelectAll={() => setSelectedIds(new Set(hydratedSongs.map((s) => String(s.id))))}
              onClearSelection={() => setSelectedIds(new Set())}
              onExit={() => { setIsSelecting(false); setSelectedIds(new Set()); }}
              onAddToPlaylist={onAddToPlaylist}
              destructiveBusy={saving || revision === null}
              onDestructiveAction={async (selectedSongs) => {
                const removed = await mutate(() => removeSongs(selectedSongs.map((s) => s.id)),
                  t('已移除 {p0} 条历史记录', { p0: selectedSongs.length }));
                if (!removed) return false;
                setIsSelecting(false);
                setSelectedIds(new Set());
              }}
              destructiveLabel={t('移除记录')}
            />
          )}
          {hydratedSongs.length === 0 ? showEmpty && (
            <div className="play-history-page__empty" role="status">
              <p>{t('暂无播放历史')}</p>
            </div>
          ) : (
            <div className="track-list track-list--detail full-song-list">
              {hydratedSongs.map((song, index) => (
                <TrackRow
                  key={song.id}
                  song={song}
                  songs={hydratedSongs}
                  index={index}
                  variant="detail"
                  showTrackSource={historyHasMixedSources}
                  showPlayCount={false}
                  currentSong={currentSong}
                  isPlaying={isPlaying}
                  playSong={(selected) => {
                    const wasActivePlaying = isPlaying && String(currentSong?.id) === String(selected?.id);
                    if (!isPlayableSong(selected) || !playFromDiscovery(selected)) return;
                    if (!wasActivePlaying) {
                      showToast(t('正在播放《{p0}》', { p0: localizeUnknownTitle(selected.title) }));
                    }
                  }}
                  isLiked={likedSongIdSet.has(String(song.id))}
                  onToggleLiked={onToggleLiked}
                  onInsertNext={onInsertNext}
                  onAddToPlaylist={onAddToPlaylist}
                  onRemove={saving || revision === null ? undefined : target => mutate(() => removeSong(target.id))}
                  removeLabel={t('从历史移除')}
                  selectable={isSelecting}
                  selected={selectedIds.has(String(song.id))}
                  onToggleSelect={toggleSelect}
                />
              ))}
            </div>
          )}
        </>
      )}

      {/* Tab 2: 歌手 */}
      {activeTab === 'artists' && (
        artistHistory.length === 0 ? showEmpty && (
          <div className="play-history-page__empty" role="status">
            <p>{t('暂无歌手播放记录')}</p>
          </div>
        ) : (
          <ul className="history-entity-list">
            {artistHistory.map((artist) => (
              <li key={artist.id || artist.name} className="history-entity-row">
                <button
                  type="button"
                  className="history-entity-row__main"
                  onClick={() => useUIStore.getState().openArtistDrawer(artist)}
                >
                  <span className="history-entity-row__cover history-entity-row__cover--round">
                    <LazyImage src={resolveCoverUrl(artist.coverUrl) || '/placeholder-album.svg'} fallback="/placeholder-album.svg" alt="" className="h-full w-full object-cover" />
                  </span>
                  <span className="history-entity-row__copy">
                    <strong>{localizeUnknownArtist(artist.name)}</strong>
                    <span>{formatRelativeTime(artist.playedAt)}</span>
                  </span>
                </button>
                <button
                  type="button"
                  className="history-entity-row__remove"
                  disabled={saving || revision === null}
                  onClick={() => void mutate(() => removeArtist(artist))}
                  aria-label={t('移除 {p0}', { p0: artist.name })}
                  title={t('移除')}
                >
                  <Trash2 size={15} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        )
      )}

      {/* Tab 3: 专辑·歌单 */}
      {activeTab === 'collections' && (
        collectionHistory.length === 0 ? showEmpty && (
          <div className="play-history-page__empty" role="status">
            <p>{t('暂无专辑或歌单记录')}</p>
          </div>
        ) : (
          <ul className="history-entity-list">
            {collectionHistory.map((entry) => (
              <li key={`${entry.kind}:${entry.id}`} className="history-entity-row">
                <button
                  type="button"
                  className="history-entity-row__main"
                  onClick={() => handleOpenCollection(entry)}
                >
                  <span className="history-entity-row__cover">
                    <LazyImage src={resolveCoverUrl(entry.coverUrl) || '/placeholder-album.svg'} fallback="/placeholder-album.svg" alt="" className="h-full w-full object-cover" />
                  </span>
                  <span className="history-entity-row__copy">
                    <strong>{entry.playlistKind === 'favorite' ? t('我的收藏') : entry.title}</strong>
                    <span>
                      {entry.kind === 'album' ? t('专辑') : t('歌单')}
                      {entry.songCount > 0 ? ` · ${t('{p0} 首', { p0: entry.songCount })}` : ''}
                      {entry.playedAt ? ` · ${formatRelativeTime(entry.playedAt)}` : ''}
                    </span>
                  </span>
                </button>
                <button
                  type="button"
                  className="history-entity-row__remove"
                  disabled={saving || revision === null}
                  onClick={() => void mutate(() => removeCollection(entry.kind, entry.id))}
                  aria-label={t('移除 {p0}', { p0: entry.title })}
                  title={t('移除')}
                >
                  <Trash2 size={15} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        )
      )}

      {/* Tab 4: 历史队列 */}
      {activeTab === 'queues' && (
        <div className="space-y-4">
          {currentQueue.length > 0 && (
            <div className="history-queue-card history-queue-card--current">
              <div className="history-queue-card__head">
                <div className="flex items-center gap-2 min-w-0">
                  <ListMusic size={17} className="text-[var(--accent)] shrink-0" aria-hidden="true" />
                  <strong className="truncate">{t('当前播放队列')}</strong>
                  <span className="text-xs text-[var(--muted)] tabular-nums">{t('{p0} 首歌曲', { p0: currentQueue.length })}</span>
                </div>
                <button
                  type="button"
                  className="secondary-button px-3 py-1.5 text-xs font-medium"
                  onClick={() => useUIStore.getState().setIsPlaylistOpen(true)}
                >
                  {t('查看队列')}
                </button>
              </div>
              {currentSong && (
                <p className="text-xs text-[var(--muted)] truncate mt-1">
                  {t('正在播放：{p0}', { p0: `${localizeUnknownTitle(currentSong.title)} - ${localizeUnknownArtist(currentSong.artist)}` })}
                </p>
              )}
            </div>
          )}

          {pastQueues.length === 0 ? (
            <div className="play-history-page__empty" role="status">
              <p>{t('切换整队播放后，上一份播放队列会自动保存在这里')}</p>
            </div>
          ) : (
            <ul className="space-y-3">
              {pastQueues.map((snapshot) => (
                <li key={snapshot.id} className="history-queue-card">
                  <div className="history-queue-card__head">
                    <div className="min-w-0">
                      <strong className="block truncate text-sm text-[var(--ink)]">
                        {snapshot.label || localizeUnknownTitle(snapshot.currentSongTitle || snapshot.songs?.[0]?.title)}
                      </strong>
                      <span className="text-xs text-[var(--muted)] tabular-nums">
                        {t('{p0} 首歌曲', { p0: snapshot.songs?.length || 0 })} · {formatRelativeTime(snapshot.savedAt)}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        className="app-section-link"
                        onClick={() => handleRestoreQueue(snapshot)}
                      >
                        <RotateCcw size={13} aria-hidden="true" />
                        <span>{t('恢复播放')}</span>
                      </button>
                      <button
                        type="button"
                        className="history-entity-row__remove"
                        onClick={() => removePastQueue(snapshot.id)}
                        aria-label={t('移除此历史队列')}
                        title={t('移除')}
                      >
                        <Trash2 size={15} aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                  <div className="history-queue-card__preview">
                    {(snapshot.songs || []).slice(0, 3).map((song) => (
                      <span key={song.id} className="history-queue-card__track">
                        <Disc3 size={12} className="shrink-0 opacity-60" aria-hidden="true" />
                        <span className="truncate">{localizeUnknownTitle(song.title)} - {localizeUnknownArtist(song.artist)}</span>
                      </span>
                    ))}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </CollectionDetailPage>
  );
}
