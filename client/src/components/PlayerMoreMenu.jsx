import React from 'react';
import { Check, FileText, FolderPlus, Info, Languages, Monitor, MoreVertical, Pencil, Puzzle, RefreshCw, Sparkles, Speaker, Star, Timer } from 'lucide-react';
import { t } from '../i18n/index.js';
import { usePlayerStore } from '../store/usePlayerStore';
import { showToast, useUIStore } from '../store/useUIStore';
import { formatSleepTimerRemaining, SLEEP_TIMER_PRESET_MINUTES, useSleepTimerStore } from '../store/useSleepTimerStore.js';
import { canReferenceAccountSong, canUseLocalSongLibrary } from '../utils/musicSource.js';
import { useFavoriteSongAction } from '../hooks/useFavoriteSongAction.js';
import { usePlayerInteractionLock } from '../hooks/usePlayerAutoHide.js';
import { usePluginMenu } from '../hooks/usePluginMenu.js';
import { applyPublishedLyricsToPlayback } from '../hooks/useLyricsFetcher.js';
import { beginPlayerLyricAction, loadPlayerLyricAction } from '../instance/lyrics/playerLyricActions.js';
import { createNativeLyricsWorkspaceApi } from '../instance/lyrics/workspaceApi.js';
import { useNativeSpeakerHost } from '../instance/speakerHost.js';
import PlayerModeChoices from './PlayerModeChoices.jsx';
import PluginActionDialog from './PluginActionDialog.jsx';
import FloatingTrackMenu, { TrackMenuGroup } from './catalog/FloatingTrackMenu.jsx';
import SongInfoMenuItems from './catalog/SongInfoMenuItems.jsx';

const SpeakerOutputSettings = React.lazy(() => import('./SpeakerOutputSettings.jsx'));

function PlayerAction({ icon: Icon, buttonRef, children, ...props }) {
  return <button ref={buttonRef} type="button" role="menuitem" className="track-row__menu-item" {...props}>
    {Icon && <Icon size={16} strokeWidth={2} aria-hidden="true" />}
    <span>{children}</span>
    {props['aria-checked'] === true && <Check size={16} className="ml-auto text-[var(--accent)]" aria-hidden="true" />}
  </button>;
}

function SleepTimerMenu({ closeMenu }) {
  const mode = useSleepTimerStore((state) => state.mode);
  const remainingMs = useSleepTimerStore((state) => state.remainingMs);
  const label = mode === 'countdown' ? t('休眠定时：{p0}', { p0: formatSleepTimerRemaining(remainingMs) })
    : mode === 'end-of-track' ? t('休眠定时：{p0}', { p0: t('本首后') }) : t('休眠定时');
  function select(action) {
    action(useSleepTimerStore.getState());
    closeMenu();
  }
  return <TrackMenuGroup label={label} icon={Timer}>
    {SLEEP_TIMER_PRESET_MINUTES.map((minutes) => <PlayerAction key={minutes}
      onClick={() => select(state => state.startMinutes(minutes))}>
      {t('{p0} 分钟后停止', { p0: minutes })}
    </PlayerAction>)}
    <PlayerAction role="menuitemradio" aria-checked={mode === 'end-of-track'}
      onClick={() => select(state => state.startEndOfTrack())}>
      {t('播完当前曲目停止')}
    </PlayerAction>
    {mode !== 'off' && <>
      <div role="separator" className="my-1 border-t border-[var(--line)]" />
      <PlayerAction onClick={() => select(state => state.cancel())}>{t('取消定时')}</PlayerAction>
    </>}
  </TrackMenuGroup>;
}

function PlayerLyricMenuItems({ onRefresh, onRescrape, onOpenWorkspace, pending }) {
  const [confirming, setConfirming] = React.useState(false);
  const warningId = React.useId();
  const cancelButton = React.useRef(null);
  const rescrapeButton = React.useRef(null);
  const returnFocus = React.useRef(false);

  React.useLayoutEffect(() => {
    if (confirming) cancelButton.current?.focus({ preventScroll: true });
    else if (returnFocus.current) {
      returnFocus.current = false;
      rescrapeButton.current?.focus({ preventScroll: true });
    }
  }, [confirming]);

  if (confirming) return <>
    <p className="px-2 py-1 text-sm text-[var(--ink-2)]" role="presentation" id={warningId}>
      {t('找到合适的歌词后，将替换本站共用的歌词。')}
    </p>
    <PlayerAction icon={Sparkles} aria-describedby={warningId}
      onClick={onRescrape}>{t('确认重新挂削')}</PlayerAction>
    <PlayerAction buttonRef={cancelButton} onClick={() => { returnFocus.current = true; setConfirming(false); }}>{t('取消')}</PlayerAction>
  </>;

  return <>
    <PlayerAction icon={RefreshCw} disabled={Boolean(pending)} onClick={onRefresh}>{t('刷新歌词')}</PlayerAction>
    <PlayerAction icon={Sparkles} buttonRef={rescrapeButton} disabled={Boolean(pending)} onClick={() => setConfirming(true)}>
      {t('重新挂削')}
    </PlayerAction>
    <PlayerAction icon={Languages} onClick={onOpenWorkspace}>{t('歌词工作台')}</PlayerAction>
  </>;
}

const lyricActionErrors = {
  LYRIC_RESCRAPE_NOT_FOUND: '没有找到合适的歌词，已有歌词仍可使用。',
  LYRIC_RESULT_CHANGED: '歌词或录音版本已变更，请刷新后重试。',
  LYRIC_ONLINE_DISABLED: '此服务器已关闭联网查词。',
};

export default function PlayerMoreMenu({ direction = 'up', showPlayerModes = false }) {
  const [isOpen, setIsOpen] = React.useState(false);
  const [speakerOpen, setSpeakerOpen] = React.useState(false);
  const [lyricAction, setLyricAction] = React.useState(null);
  const moreButtonRef = React.useRef(null);
  const initialFocus = React.useRef('first');
  const currentSong = usePlayerStore((state) => state.currentSong);
  const playbackOwner = usePlayerStore((state) => state.playbackOwnershipGeneration);
  const timerActive = useSleepTimerStore((state) => state.mode !== 'off');
  const isAuthenticated = useUIStore((state) => Boolean(state.authSession.authenticated));
  const isAdmin = useUIStore((state) => Boolean(state.authSession.authenticated) && state.authSession?.user?.role === 'admin');
  const openAddToPlaylist = useUIStore((state) => state.openAddToPlaylist);
  const openQuickSongEdit = useUIStore((state) => state.openQuickSongEdit);
  const openLyricsWorkspace = useUIStore((state) => state.openLyricsWorkspace);
  const playerMode = useUIStore((state) => state.playerMode);
  const setPlayerMode = useUIStore((state) => state.setPlayerMode);
  const { isFavorite, toggleFavorite, pendingSongIds } = useFavoriteSongAction();
  const pluginMenu = usePluginMenu('menu.player');
  const speakerHost = useNativeSpeakerHost();
  usePlayerInteractionLock(isOpen);

  const closeMenu = React.useCallback((restoreFocus = true) => {
    setIsOpen(false);
    if (restoreFocus) moreButtonRef.current?.focus({ preventScroll: true });
  }, []);

  async function runLyricAction(replace) {
    if (lyricAction || !currentSong?.id) return;
    const session = useUIStore.getState().authSession;
    const { playbackOwnershipGeneration, lyricsRefreshRevision, lyricsResultRef } = usePlayerStore.getState();
    if (!session?.authenticated || session.mustChangePassword || !session.user?.accountId || !session.csrfToken) return;
    const isCurrent = () => {
      const active = useUIStore.getState().authSession;
      const player = usePlayerStore.getState();
      return active?.authenticated && !active.mustChangePassword && active.user?.accountId === session.user.accountId
        && active.csrfToken === session.csrfToken && player.currentSong === currentSong
        && player.playbackOwnershipGeneration === playbackOwnershipGeneration
        && player.lyricsRefreshRevision === lyricsRefreshRevision;
    };
    if (playbackOwner !== playbackOwnershipGeneration || !isCurrent()) return;
    const finish = beginPlayerLyricAction(isCurrent);
    if (!finish) {
      showToast(t('正在更新歌词…'));
      return;
    }
    setLyricAction(replace ? 'rescrape' : 'refresh');
    closeMenu();
    try {
      const api = createNativeLyricsWorkspaceApi({ session, isCurrent });
      const lyrics = await loadPlayerLyricAction(api, currentSong.id, { replace, resultRef: lyricsResultRef });
      if (isCurrent() && applyPublishedLyricsToPlayback(currentSong.id, lyrics)) {
        showToast(t(replace ? '共享歌词已更新' : '歌词已刷新'));
      }
    } catch (error) {
      if (isCurrent() && error?.name !== 'AbortError') {
        showToast(t(lyricActionErrors[error?.code] || '歌词请求暂时无法完成，请重试。'));
      }
    } finally {
      finish();
      setLyricAction(null);
    }
  }
  const isLiked = isFavorite(currentSong);
  const favoritePending = currentSong?.id && pendingSongIds.has(String(currentSong.id));
  const hasAccountSong = isAuthenticated && currentSong?.id && canReferenceAccountSong(currentSong);
  const interactionLabel = timerActive ? t('更多操作') + ' · ' + t('休眠定时') : t('更多操作');
  return <div className="relative inline-flex items-center shrink-0" onClick={(event) => event.stopPropagation()}>
    <button ref={moreButtonRef} type="button" aria-label={interactionLabel} aria-expanded={isOpen} aria-haspopup="menu"
      onKeyDown={event => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        event.preventDefault();
        event.stopPropagation();
        initialFocus.current = event.key === 'ArrowUp' ? 'last' : 'first';
        setIsOpen(true);
      }}
      onClick={() => { initialFocus.current = 'first'; setIsOpen(value => !value); }}
      className="relative w-7 h-6 inline-flex items-center justify-center text-white/70 hover:text-white transition-colors active:scale-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white/70 cursor-pointer shrink-0"
      title={interactionLabel}>
      <MoreVertical size={20} strokeWidth={2.25} aria-hidden="true" />
      {timerActive && <Timer size={10} strokeWidth={2.25} aria-hidden="true" className="absolute right-0 top-0 text-[var(--accent)]" />}
    </button>
    {isOpen && <FloatingTrackMenu anchorRef={moreButtonRef} onDismiss={closeMenu} label={t('播放器更多操作')}
      direction={direction} playerMenu autoFocusFirstItem focusPosition={initialFocus.current}>
      {hasAccountSong && <>
        <PlayerAction icon={Star} role="menuitemcheckbox" aria-checked={isLiked} disabled={Boolean(favoritePending)}
          onClick={event => void toggleFavorite(currentSong, event)}>
          {isLiked ? t('移出我的收藏') : t('加入我的收藏')}
        </PlayerAction>
        <PlayerAction icon={FolderPlus} onClick={() => { closeMenu(false); openAddToPlaylist(currentSong); }}>
          {t('加入歌单')}
        </PlayerAction>
      </>}
      {currentSong?.id && <TrackMenuGroup label={t('歌曲信息')} icon={Info}>
        <SongInfoMenuItems song={currentSong} closeMenu={closeMenu} />
        {isAdmin && canUseLocalSongLibrary(currentSong) &&
          <PlayerAction icon={Pencil} onClick={() => { closeMenu(false); openQuickSongEdit(currentSong.id, moreButtonRef.current); }}>
            {t('编辑歌曲信息')}
          </PlayerAction>}
      </TrackMenuGroup>}
      {isAuthenticated && currentSong?.id && <TrackMenuGroup label={t('歌词工具')} icon={FileText}>
        <PlayerLyricMenuItems key={`${currentSong.id}:${playbackOwner}`}
          pending={lyricAction}
          onRefresh={() => void runLyricAction(false)}
          onRescrape={() => void runLyricAction(true)}
          onOpenWorkspace={() => { closeMenu(false); openLyricsWorkspace(currentSong); }} />
      </TrackMenuGroup>}
      <SleepTimerMenu closeMenu={closeMenu} />
      {showPlayerModes && <TrackMenuGroup label={t('播放器形态')} icon={Monitor}>
        <PlayerModeChoices currentMode={playerMode}
          onSelect={(mode) => { closeMenu(); if (mode !== playerMode) setPlayerMode(mode); }} />
      </TrackMenuGroup>}
      {speakerHost && <PlayerAction icon={Speaker} onClick={() => { closeMenu(false); setSpeakerOpen(true); }}>
        {t('音箱输出')}
      </PlayerAction>}
      {pluginMenu.entries.map(entry => <PlayerAction key={entry.pluginId + ':' + entry.id} icon={entry.icon || Puzzle}
        onClick={() => { closeMenu(false); pluginMenu.open(entry); }}>
        {entry.labelKey ? entry.label : t(entry.label)}
      </PlayerAction>)}
    </FloatingTrackMenu>}
    {pluginMenu.selection && <PluginActionDialog selection={pluginMenu.selection}
      onClose={() => { pluginMenu.close(); moreButtonRef.current?.focus({ preventScroll: true }); }} />}
    {speakerOpen && speakerHost && <React.Suspense fallback={null}><SpeakerOutputSettings host={speakerHost}
      onClose={() => { setSpeakerOpen(false); moreButtonRef.current?.focus({ preventScroll: true }); }} /></React.Suspense>}
  </div>;
}
