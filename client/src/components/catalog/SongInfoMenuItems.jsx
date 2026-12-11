import React from 'react';
import { Copy, Disc3, Hash, UserRound } from 'lucide-react';
import { localizeUnknownArtist, localizeUnknownTitle, t } from '../../i18n/index.js';
import { showToast, useUIStore } from '../../store/useUIStore.js';
import { artistFromSong } from '../../utils/musicSource.js';
import { formatPath, syncBrowserHistory } from '../../utils/navigation.js';

export default function SongInfoMenuItems({ song, closeMenu }) {
  const artist = artistFromSong(song);
  const hasArtist = artist?.name && artist.name !== '未知艺术家';
  const hasId = typeof song?.id === 'string' && /^[A-Za-z0-9_-]{1,256}$/u.test(song.id);
  function navigate(action) {
    closeMenu(false);
    const ui = useUIStore.getState();
    if (ui.isFullScreen) ui.setIsFullScreen(false);
    if (ui.isPlaylistOpen) ui.setIsPlaylistOpen(false);
    action(ui);
  }
  async function copy(text, message) {
    const focus = document.activeElement;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const input = document.createElement('textarea');
        input.value = text;
        input.readOnly = true;
        input.style.cssText = 'position:fixed;top:-9999px;left:-9999px;opacity:0;';
        document.body.appendChild(input);
        try {
          input.select();
          if (!document.execCommand('copy')) throw new Error('Clipboard copy unavailable');
        } finally {
          input.remove();
          if (focus?.isConnected) focus.focus({ preventScroll: true });
        }
      }
      showToast(t(message));
    } catch {
      showToast(t('复制失败，请手动复制'));
    }
    closeMenu();
  }
  return <>
    {hasArtist && <button type="button" role="menuitem" className="track-row__menu-item"
      onClick={() => navigate(ui => ui.openArtistDrawer(artist))}>
      <UserRound size={16} aria-hidden="true" /><span>{t('查看歌手')}</span>
    </button>}
    {song.albumId && <button type="button" role="menuitem" className="track-row__menu-item"
      onClick={() => navigate(() => syncBrowserHistory(formatPath({ type: 'album', id: song.albumId })))}>
      <Disc3 size={16} aria-hidden="true" /><span>{t('查看专辑')}</span>
    </button>}
    <button type="button" role="menuitem" className="track-row__menu-item"
      onClick={() => void copy(`${localizeUnknownTitle(song.title)} - ${localizeUnknownArtist(song.artist)}`, '已复制歌曲信息')}>
      <Copy size={16} aria-hidden="true" /><span>{t('复制歌曲信息')}</span>
    </button>
    {hasId && <button type="button" role="menuitem" className="track-row__menu-item"
      onClick={() => void copy(`id:${song.id}`, '已复制歌曲 ID')}>
      <Hash size={16} aria-hidden="true" /><span>{t('复制歌曲 ID')}</span>
    </button>}
  </>;
}
