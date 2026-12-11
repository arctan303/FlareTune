import { canUseLocalSongLibrary, canReferenceAccountSong } from '../../utils/musicSource.js';
import { t } from '../../i18n/index.js';
import React from 'react';
import { FolderPlus, Info, ListEnd, ListPlus, Pencil, Puzzle, Star, Trash2 } from 'lucide-react';
import { useUIStore } from '../../store/useUIStore.js';
import { enqueueWithFeedback } from '../../services/playerActions.js';
import { isPlayableSong } from '../../utils.js';
import FloatingTrackMenu, { TrackMenuGroup } from './FloatingTrackMenu.jsx';
import SongInfoMenuItems from './SongInfoMenuItems.jsx';
import { usePluginMenu } from '../../hooks/usePluginMenu.js';
import PluginActionDialog from '../PluginActionDialog.jsx';

export default function SongActionsMenu({
  song,
  anchorRef,
  onClose,
  isLiked,
  isLikePending = false,
  onToggleLiked,
  onInsertNext,
  onEnqueue,
  onAddToPlaylist,
  onRemove,
  removeLabel = '移除',
  autoFocusFirstItem = true,
}) {
  const isAdmin = useUIStore((state) => state.authSession?.user?.role === 'admin');
  const pluginMenu = usePluginMenu('menu.song', { song });
  const openQuickSongEdit = useUIStore((state) => state.openQuickSongEdit);
  const playable = isPlayableSong(song);
  const dismiss = React.useCallback((restoreFocus = true) => {
    onClose?.();
    if (restoreFocus !== false) anchorRef.current?.focus({ preventScroll: true });
  }, [anchorRef, onClose]);

  const run = (action) => (event) => {
    event.stopPropagation();
    dismiss();
    action?.(song, event);
  };

  // 对齐 Android：切换收藏只刷新状态，不关闭菜单
  const toggleLiked = (event) => {
    event.stopPropagation();
    if (isLikePending) return;
    onToggleLiked?.(song, event);
  };

  const handleEnqueue = (event) => {
    event.stopPropagation();
    dismiss();
    if (onEnqueue) onEnqueue(song, event);
    else enqueueWithFeedback(song, event);
  };

  if (pluginMenu.selection) return <PluginActionDialog selection={pluginMenu.selection} onClose={dismiss} />;

  return (
    <FloatingTrackMenu
      anchorRef={anchorRef}
      onDismiss={dismiss}
      label={t('{p0} 的歌曲选项', { p0: song.title })}
      autoFocusFirstItem={autoFocusFirstItem}
      onClick={(event) => event.stopPropagation()}
    >
      {canReferenceAccountSong(song) && onToggleLiked && (
        <button
          type="button"
          role="menuitem"
          className={`track-row__menu-item ${isLiked ? 'text-[var(--accent)]' : ''}`}
          disabled={isLikePending}
          onClick={toggleLiked}
        >
          <Star size={17} fill={isLiked ? 'currentColor' : 'none'} aria-hidden="true" />
          <span>{isLiked ? t('已收藏') : t('加入收藏')}</span>
        </button>
      )}
      {playable && onInsertNext && (
        <button type="button" role="menuitem" className="track-row__menu-item" onClick={run(onInsertNext)}>
          <ListPlus size={16} aria-hidden="true" />
          <span>{t('插播到下一首')}</span>
        </button>
      )}
      {playable && (
        <button type="button" role="menuitem" className="track-row__menu-item" onClick={handleEnqueue}>
          <ListEnd size={16} aria-hidden="true" />
          <span>{t('加入播放队列')}</span>
        </button>
      )}
      {canReferenceAccountSong(song) && onAddToPlaylist && (
        <button type="button" role="menuitem" className="track-row__menu-item" onClick={run(onAddToPlaylist)}>
          <FolderPlus size={16} aria-hidden="true" />
          <span>{t('加入歌单')}</span>
        </button>
      )}
      <TrackMenuGroup label={t('歌曲信息')} icon={Info}>
        <SongInfoMenuItems song={song} closeMenu={dismiss} />
      </TrackMenuGroup>
      {pluginMenu.entries.map((entry) => {
        const Icon = entry.icon || Puzzle;
        return (
          <button
            key={`${entry.pluginId}:${entry.id}`}
            type="button"
            role="menuitem"
            className="track-row__menu-item"
            onClick={(event) => {
              event.stopPropagation();
              pluginMenu.open(entry);
            }}
          >
            <Icon size={16} aria-hidden="true" />
            <span>{entry.labelKey ? entry.label : t(entry.label)}</span>
          </button>
        );
      })}
      {isAdmin && canUseLocalSongLibrary(song) && (
        <button
          type="button"
          role="menuitem"
          className="track-row__menu-item"
          onClick={(event) => {
            event.stopPropagation();
            onClose?.();
            openQuickSongEdit(song.id, anchorRef.current);
          }}
        >
          <Pencil size={16} aria-hidden="true" />
          <span>{t('编辑歌曲信息')}</span>
        </button>
      )}
      {onRemove && (
        <button type="button" role="menuitem" className="track-row__menu-item text-[var(--danger)]" onClick={run(onRemove)}>
          <Trash2 size={16} aria-hidden="true" />
          <span>{removeLabel}</span>
        </button>
      )}
    </FloatingTrackMenu>
  );
}
