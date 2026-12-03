import { artistFromSong, canUseLocalSongLibrary, canReferenceAccountSong } from '../../utils/musicSource.js';
import { localizeUnknownArtist, localizeUnknownTitle, t } from '../../i18n/index.js';
import React from 'react';
import { Copy, Disc3, FolderPlus, ListEnd, ListPlus, Pencil, Puzzle, Star, Trash2, UserRound } from 'lucide-react';
import { showToast, useUIStore } from '../../store/useUIStore.js';
import { enqueueWithFeedback } from '../../services/playerActions.js';
import { formatPath, syncBrowserHistory } from '../../utils/navigation.js';
import { isPlayableSong } from '../../utils.js';
import FloatingTrackMenu from './FloatingTrackMenu.jsx';
import { usePluginMenu } from '../../hooks/usePluginMenu.js';
import PluginActionDialog from '../PluginActionDialog.jsx';

function dismissShellOverlaysBeforeNavigate() {
  const ui = useUIStore.getState();
  if (ui.isFullScreen) ui.setIsFullScreen(false);
  if (ui.isPlaylistOpen) ui.setIsPlaylistOpen(false);
}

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
  const artistTarget = React.useMemo(() => {
    const info = artistFromSong(song);
    return info?.name && info.name !== '未知艺术家' ? info : null;
  }, [song]);
  const albumId = typeof song?.albumId === 'string' && song.albumId.trim() ? song.albumId.trim() : null;

  const dismiss = React.useCallback(() => {
    onClose?.();
    anchorRef.current?.focus();
  }, [anchorRef, onClose]);

  React.useEffect(() => {
    const onKeyDown = (event) => {
      if (pluginMenu.selection) return;
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      dismiss();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [dismiss, pluginMenu.selection]);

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

  const handleViewArtist = (event) => {
    event.stopPropagation();
    if (!artistTarget) return;
    onClose?.();
    dismissShellOverlaysBeforeNavigate();
    useUIStore.getState().openArtistDrawer(artistTarget);
  };

  const handleViewAlbum = (event) => {
    event.stopPropagation();
    if (!albumId) return;
    onClose?.();
    dismissShellOverlaysBeforeNavigate();
    syncBrowserHistory(formatPath({ type: 'album', id: albumId }));
  };

  const handleCopyInfo = async (event) => {
    event.stopPropagation();
    dismiss();
    const text = `${localizeUnknownTitle(song.title)} - ${localizeUnknownArtist(song.artist)}`;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const textarea = document.createElement('textarea');
        textarea.value = text;
        textarea.setAttribute('readonly', '');
        textarea.style.cssText = 'position:fixed;top:-9999px;left:-9999px;opacity:0;';
        document.body.appendChild(textarea);
        textarea.select();
        const copied = document.execCommand('copy');
        document.body.removeChild(textarea);
        if (!copied) throw new Error('Clipboard copy unavailable');
      }
      showToast(t('已复制歌曲信息'));
    } catch {
      showToast(t('复制失败，请手动复制'));
    }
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
      {artistTarget && (
        <button type="button" role="menuitem" className="track-row__menu-item" onClick={handleViewArtist}>
          <UserRound size={16} aria-hidden="true" />
          <span>{t('查看歌手')}</span>
        </button>
      )}
      {albumId && (
        <button type="button" role="menuitem" className="track-row__menu-item" onClick={handleViewAlbum}>
          <Disc3 size={16} aria-hidden="true" />
          <span>{t('查看专辑')}</span>
        </button>
      )}
      <button type="button" role="menuitem" className="track-row__menu-item" onClick={handleCopyInfo}>
        <Copy size={16} aria-hidden="true" />
        <span>{t('复制歌曲信息')}</span>
      </button>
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
