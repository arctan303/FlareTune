import { artistFromSong, canUseLocalSongLibrary, canReferenceAccountSong } from '../utils/musicSource.js';
import { localizeUnknownArtist, localizeUnknownTitle, t } from '../i18n/index.js';
import React from 'react';
import { Copy, Disc3, FolderPlus, MoreVertical, Pencil, Languages, Puzzle, Speaker, UserRound } from 'lucide-react';
import { usePlayerStore } from '../store/usePlayerStore';
import { showToast, useUIStore } from '../store/useUIStore';
import { formatPath, syncBrowserHistory } from '../utils/navigation.js';
import PlayerModeChoices from './PlayerModeChoices.jsx';
import { usePlayerMenu } from '../hooks/usePlayerMenu.js';
import { usePluginMenu } from '../hooks/usePluginMenu.js';
import PluginActionDialog from './PluginActionDialog.jsx';
import { useNativeSpeakerHost } from '../instance/speakerHost.js';
const SpeakerOutputSettings = React.lazy(() => import('./SpeakerOutputSettings.jsx'));

/**
 * 播放器统一二级更多操作菜单 (支持向上下两个方向展开)
 * 收纳当前歌曲操作与歌词工作台；移动全屏时也提供明确的双形态选择。
 */
export default function PlayerMoreMenu({
    direction = 'up',
    showPlayerModes = false,
}) {
    const [isOpen, setIsOpen] = React.useState(false);
    const pluginMenu = usePluginMenu('menu.player');
    const speakerHost = useNativeSpeakerHost();
    const [speakerOpen, setSpeakerOpen] = React.useState(false);
    const [mounted, setMounted] = React.useState(false);
    const [visible, setVisible] = React.useState(false);
    const moreButtonRef = React.useRef(null);
    const menuRef = React.useRef(null);
    const iconStrokeWidth = 1.75;
    const isDown = direction === 'down';

    const menu = usePlayerMenu({ isOpen, setIsOpen, triggerRef: moreButtonRef, menuRef, mounted });

    React.useEffect(() => {
        if (isOpen) {
            setMounted(true);
            const rafId = requestAnimationFrame(() => {
                setVisible(true);
            });
            return () => cancelAnimationFrame(rafId);
        }
        setVisible(false);
        const timer = setTimeout(() => {
            setMounted(false);
        }, 180);
        return () => clearTimeout(timer);
    }, [isOpen]);

    const isAuthenticated = useUIStore((state) => Boolean(state.authSession.authenticated));
    const isAdmin = useUIStore((state) => Boolean(state.authSession.authenticated) && state.authSession?.user?.role === 'admin');
    const currentSong = usePlayerStore((state) => state.currentSong);
    const openAddToPlaylist = useUIStore((state) => state.openAddToPlaylist);
    const openQuickSongEdit = useUIStore((state) => state.openQuickSongEdit);
    const openLyricsWorkspace = useUIStore((state) => state.openLyricsWorkspace);
    const playerMode = useUIStore((state) => state.playerMode);
    const setPlayerMode = useUIStore((state) => state.setPlayerMode);

    return (
        <div className="relative inline-flex items-center shrink-0" onClick={(event) => event.stopPropagation()}>
            <button
                ref={moreButtonRef}
                type="button"
                aria-label={t("更多操作")}
                aria-expanded={isOpen}
                aria-haspopup="menu"
                onKeyDown={menu.onTriggerKeyDown}
                onClick={() => setIsOpen((prev) => !prev)}
                className={`w-7 h-6 inline-flex items-center justify-center text-white/70 hover:text-white transition-colors active:scale-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white/70 cursor-pointer shrink-0 ${isOpen ? 'text-white' : ''}`}
                title={t("更多操作")}
            >
                <MoreVertical size={20} strokeWidth={2} />
            </button>

            {mounted && (
                <>
                    <div
                        className={`fixed inset-0 z-40 transition-opacity duration-200 ${
                            visible ? 'opacity-100' : 'opacity-0 pointer-events-none'
                        }`}
                        onClick={() => menu.closeMenu()}
                    />
                    <div
                        role="menu"
                        ref={menuRef}
                        {...menu.menuProps}
                        aria-hidden={!isOpen || undefined}
                        inert={!isOpen ? '' : undefined}
                        aria-label={t("播放器更多操作")}
                        className={`classic-controls__menu absolute right-0 glass-panel !rounded-2xl p-2 flex flex-col gap-1 w-max min-w-52 max-w-[calc(100vw-2rem)] shadow-2xl z-50 transform origin-${
                            isDown ? 'top-right' : 'bottom-right'
                        } transition-all duration-200 ease-out ${
                            isDown ? 'top-full mt-2' : 'bottom-full mb-2'
                        } ${
                            visible ? 'scale-100 opacity-100' : 'scale-[0.96] opacity-0 pointer-events-none'
                        }`}
                    >
                        {showPlayerModes && (
                            <div role="group" aria-label={t("播放器形态")} className="border-b border-white/10 pb-1 mb-1">
                                <PlayerModeChoices
                                    currentMode={playerMode}
                                    onSelect={(mode) => {
                                        menu.closeMenu();
                                        if (mode !== playerMode) setPlayerMode(mode);
                                    }}
                                />
                            </div>
                        )}

                        {isAuthenticated && currentSong?.id && canReferenceAccountSong(currentSong) && (
                            <button
                                type="button"
                                role="menuitem"
                                tabIndex={-1}
                                onClick={() => {
                                    menu.closeMenu(false);
                                    openAddToPlaylist(currentSong);
                                }}
                                className="classic-controls__menu-item flex items-center gap-3 px-3 py-2 rounded-xl text-sm transition-all text-gray-300 hover:text-white hover:bg-white/10 text-left focus:outline-none cursor-pointer"
                            >
                                <div className="classic-controls__menu-icon shrink-0 text-white/70">
                                    <FolderPlus size={16} strokeWidth={iconStrokeWidth} />
                                </div>
                                <span className="classic-controls__menu-label">{t("加入歌单")}</span>
                            </button>
                        )}

                        {currentSong?.artist && (
                            <button
                                type="button"
                                role="menuitem"
                                tabIndex={-1}
                                onClick={() => {
                                    menu.closeMenu(false);
                                    const target = artistFromSong(currentSong);
                                    if (!target?.name) return;
                                    useUIStore.getState().setIsFullScreen(false);
                                    useUIStore.getState().openArtistDrawer(target);
                                }}
                                className="classic-controls__menu-item flex items-center gap-3 px-3 py-2 rounded-xl text-sm transition-all text-gray-300 hover:text-white hover:bg-white/10 text-left focus:outline-none cursor-pointer"
                            >
                                <div className="classic-controls__menu-icon shrink-0 text-white/70">
                                    <UserRound size={16} strokeWidth={iconStrokeWidth} />
                                </div>
                                <span className="classic-controls__menu-label">{t("查看歌手")}</span>
                            </button>
                        )}

                        {currentSong?.albumId && (
                            <button
                                type="button"
                                role="menuitem"
                                tabIndex={-1}
                                onClick={() => {
                                    menu.closeMenu(false);
                                    useUIStore.getState().setIsFullScreen(false);
                                    syncBrowserHistory(formatPath({ type: 'album', id: currentSong.albumId }));
                                }}
                                className="classic-controls__menu-item flex items-center gap-3 px-3 py-2 rounded-xl text-sm transition-all text-gray-300 hover:text-white hover:bg-white/10 text-left focus:outline-none cursor-pointer"
                            >
                                <div className="classic-controls__menu-icon shrink-0 text-white/70">
                                    <Disc3 size={16} strokeWidth={iconStrokeWidth} />
                                </div>
                                <span className="classic-controls__menu-label">{t("查看专辑")}</span>
                            </button>
                        )}

                        {currentSong?.title && (
                            <button
                                type="button"
                                role="menuitem"
                                tabIndex={-1}
                                onClick={async () => {
                                    menu.closeMenu(false);
                                    const text = `${localizeUnknownTitle(currentSong.title)} - ${localizeUnknownArtist(currentSong.artist)}`;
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
                                        showToast(t("已复制歌曲信息"));
                                    } catch {
                                        showToast(t("复制失败，请手动复制"));
                                    }
                                }}
                                className="classic-controls__menu-item flex items-center gap-3 px-3 py-2 rounded-xl text-sm transition-all text-gray-300 hover:text-white hover:bg-white/10 text-left focus:outline-none cursor-pointer"
                            >
                                <div className="classic-controls__menu-icon shrink-0 text-white/70">
                                    <Copy size={16} strokeWidth={iconStrokeWidth} />
                                </div>
                                <span className="classic-controls__menu-label">{t("复制歌曲信息")}</span>
                            </button>
                        )}

                        {isAdmin && currentSong?.id && canUseLocalSongLibrary(currentSong) && (
                            <button
                                type="button"
                                role="menuitem"
                                tabIndex={-1}
                                onClick={() => {
                                    menu.closeMenu(false);
                                    openQuickSongEdit(currentSong.id, moreButtonRef.current);
                                }}
                                className="classic-controls__menu-item flex items-center gap-3 px-3 py-2 rounded-xl text-sm transition-all text-gray-300 hover:text-white hover:bg-white/10 text-left focus:outline-none cursor-pointer"
                            >
                                <div className="classic-controls__menu-icon shrink-0 text-white/70">
                                    <Pencil size={16} strokeWidth={iconStrokeWidth} />
                                </div>
                                <span className="classic-controls__menu-label">{t("编辑歌曲信息")}</span>
                            </button>
                        )}

                        {pluginMenu.entries.map(entry => {
                          const Icon = entry.icon || Puzzle;
                          return (
                            <button type="button" role="menuitem" tabIndex={-1}
                                key={`${entry.pluginId}:${entry.id}`}
                                onClick={() => { menu.closeMenu(false); pluginMenu.open(entry); }}
                                className="classic-controls__menu-item flex items-center gap-3 px-3 py-2 rounded-xl text-sm transition-all text-gray-300 hover:text-white hover:bg-white/10 text-left focus:outline-none cursor-pointer">
                                <div className="classic-controls__menu-icon shrink-0 text-white/70"><Icon size={16} strokeWidth={iconStrokeWidth} /></div>
                                <span className="classic-controls__menu-label">{entry.labelKey ? entry.label : t(entry.label)}</span>
                            </button>
                          );
                        })}

                        {isAuthenticated && currentSong?.id && (
                            <button
                                type="button"
                                role="menuitem"
                                tabIndex={-1}
                                onClick={() => {
                                    openLyricsWorkspace(currentSong);
                                    menu.closeMenu(false);
                                }}
                                className="classic-controls__menu-item flex items-center gap-3 px-3 py-2 rounded-xl text-sm transition-all text-gray-300 hover:text-white hover:bg-white/10 text-left focus:outline-none cursor-pointer"
                                title={t("打开歌词工作台")}
                            >
                                <div className="classic-controls__menu-icon shrink-0 text-white/70">
                                    <Languages size={16} strokeWidth={iconStrokeWidth} />
                                </div>
                                <span className="classic-controls__menu-label">{t("歌词工作台")}</span>
                            </button>
                        )}
                        {speakerHost && <button type="button" role="menuitem" tabIndex={-1}
                          onClick={() => { menu.closeMenu(false); setSpeakerOpen(true); }}
                          className="classic-controls__menu-item flex items-center gap-3 px-3 py-2 rounded-xl text-sm transition-all text-gray-300 hover:text-white hover:bg-white/10 text-left focus:outline-none cursor-pointer">
                          <div className="classic-controls__menu-icon shrink-0 text-white/70"><Speaker size={16} strokeWidth={iconStrokeWidth} /></div>
                          <span className="classic-controls__menu-label">{t('音箱输出')}</span>
                        </button>}
                    </div>
                </>
            )}
            {pluginMenu.selection && <PluginActionDialog selection={pluginMenu.selection} onClose={() => { pluginMenu.close(); moreButtonRef.current?.focus(); }} />}
            {speakerOpen && speakerHost && <React.Suspense fallback={null}><SpeakerOutputSettings host={speakerHost}
              onClose={() => { setSpeakerOpen(false); moreButtonRef.current?.focus(); }} /></React.Suspense>}
        </div>
    );
}
