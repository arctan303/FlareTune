import React from 'react';
import { CheckSquare, FolderPlus, ListPlus, Play, Square, Trash2, X } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { usePlayerStore } from '../../store/usePlayerStore.js';
import { enqueueWithFeedback } from '../../services/playerActions.js';
import { isPlayableSong } from '../../utils.js';
import { useSourceAvailabilityRevision } from '../../services/sourceAvailability.js';
import { canReferenceAccountSong } from '../../utils/musicSource.js';

export default function BatchSongBar({
  songs = [],
  selectedIds = new Set(),
  onToggleSelectAll,
  onClearSelection,
  onExit,
  onAddToPlaylist,
  onDestructiveAction,
  destructiveLabel,
  destructiveBusy = false,
  playbackOptions,
}) {
  const playSong = usePlayerStore((state) => state.playSong);
  const sourceAvailabilityRevision = useSourceAvailabilityRevision();
  const selectedSongs = React.useMemo(
    () => songs.filter((song) => selectedIds.has(String(song.id))),
    [songs, selectedIds],
  );
  const playableSelected = React.useMemo(
    () => selectedSongs.filter(isPlayableSong),
    [selectedSongs, sourceAvailabilityRevision],
  );
  const referenceableSelected = React.useMemo(
    () => selectedSongs.filter(canReferenceAccountSong),
    [selectedSongs],
  );
  const allSelected = songs.length > 0 && selectedSongs.length === songs.length;

  const handlePlay = () => {
    if (!playableSelected.length) return;
    playSong(playableSelected[0], playableSelected, playbackOptions);
    onExit?.();
  };

  const handleEnqueue = (event) => {
    if (!playableSelected.length) return;
    enqueueWithFeedback(playableSelected, event, playbackOptions);
    onExit?.();
  };

  const handleAddToPlaylist = (event) => {
    if (!referenceableSelected.length) return;
    onAddToPlaylist?.(referenceableSelected, event);
  };

  return (
    <div className="batch-song-bar" role="region" aria-label={t('批量歌曲操作')}>
      <div className="batch-song-bar__info">
        <button
          type="button"
          className="batch-song-bar__icon-btn"
          onClick={onExit}
          aria-label={t('退出多选')}
          title={t('退出多选')}
        >
          <X size={16} aria-hidden="true" />
        </button>
        <span className="batch-song-bar__count">
          {t('已选择 {p0} 首', { p0: selectedSongs.length })}
        </span>
        {songs.length > 0 && (
          <button
            type="button"
            className="batch-song-bar__link"
            onClick={allSelected ? onClearSelection : onToggleSelectAll}
          >
            {allSelected ? <CheckSquare size={15} aria-hidden="true" /> : <Square size={15} aria-hidden="true" />}
            <span>{allSelected ? t('取消全选') : t('全选')}</span>
          </button>
        )}
      </div>
      <div className="batch-song-bar__actions">
        <button
          type="button"
          className="batch-song-bar__btn batch-song-bar__btn--primary"
          disabled={!playableSelected.length}
          onClick={handlePlay}
        >
          <Play size={14} fill="currentColor" aria-hidden="true" />
          <span>{t('播放')}</span>
        </button>
        <button
          type="button"
          className="batch-song-bar__btn"
          disabled={!playableSelected.length}
          onClick={handleEnqueue}
        >
          <ListPlus size={15} aria-hidden="true" />
          <span>{t('加入播放队列')}</span>
        </button>
        {onAddToPlaylist && (
          <button
            type="button"
            className="batch-song-bar__btn"
            disabled={!referenceableSelected.length}
            onClick={handleAddToPlaylist}
          >
            <FolderPlus size={15} aria-hidden="true" />
            <span>{t('加入歌单')}</span>
          </button>
        )}
        {onDestructiveAction && destructiveLabel && (
          <button
            type="button"
            className="batch-song-bar__btn batch-song-bar__btn--danger"
            disabled={!selectedSongs.length || destructiveBusy}
            onClick={() => onDestructiveAction(selectedSongs)}
          >
            <Trash2 size={15} aria-hidden="true" />
            <span>{destructiveLabel}</span>
          </button>
        )}
      </div>
    </div>
  );
}
