import { t } from '../i18n/index.js';
import { trackSourceLabel } from '../utils/catalogIdentity.js';
import { listHasMixedSources } from '../utils/musicSource.js';
import React from 'react';
import { X, Trash2, ListMusic, Compass, Loader2, GripVertical, Disc, MoreVertical, ListPlus } from 'lucide-react';
import { usePlayerStore } from '../store/usePlayerStore';
import { showToast, useUIStore } from '../store/useUIStore';
import { accountPlaylistsStore } from '../accountPlaylists.js';
import {
    MAX_QUEUE_PLAYLIST_NAME_LENGTH,
    MAX_QUEUE_PLAYLIST_TRACKS,
    extractSaveableQueueTrackIds,
    formatDefaultQueueTimestamp,
    saveQueueAsPlaylist,
    validateQueuePlaylistName,
} from '../utils/saveQueueAsPlaylist.js';
import { useFavoriteSongAction } from '../hooks/useFavoriteSongAction.js';
import { insertNextWithFeedback } from '../services/playerActions.js';
import SongActionsMenu from './catalog/SongActionsMenu.jsx';
import QualityBadge from './QualityBadge';
import LazyImage from './LazyImage';
import { useShallow } from 'zustand/react/shallow';
import { getCenteredQueueScrollTop } from '../utils/queueScroll';
import useVerticalReorderDrag from '../hooks/useVerticalReorderDrag.js';
import DrawerFrame from './drawers/DrawerFrame';
import { useDrawerTransition } from './drawers/useDrawerTransition';
import { usePluginContribution } from '../plugins/contributions.js';
import { isPlayableSong } from '../utils.js';
import { useSourceAvailabilityRevision } from '../services/sourceAvailability.js';

const inactiveQueueControls = Object.freeze({ available: false, actions: Object.freeze({}) });


export default function PlaylistDrawer() {
    const {
        playlist,
        currentSong,
        isPlaying,
        clearPlaylist,
        playSong,
        removePlaylistSong,
        reorderPlaylist,
    } = usePlayerStore(useShallow((state) => ({
        playlist: state.playlist,
        currentSong: state.currentSong,
        isPlaying: state.isPlaying,
        clearPlaylist: state.clearPlaylist,
        playSong: state.playSong,
        removePlaylistSong: state.removePlaylistSong,
        reorderPlaylist: state.reorderPlaylist,
    })));
    const randomRoam = usePluginContribution('roam', 'queue-controls', inactiveQueueControls);
    const QueueFooter = randomRoam.renderers?.footer;
    const { isPlaylistOpen, setIsPlaylistOpen, isFullScreen, authenticated, openAddToPlaylist } = useUIStore(useShallow((state) => ({
        isPlaylistOpen: state.isPlaylistOpen,
        setIsPlaylistOpen: state.setIsPlaylistOpen,
        isFullScreen: state.isFullScreen,
        authenticated: Boolean(state.authSession.authenticated),
        openAddToPlaylist: state.openAddToPlaylist,
    })));
    const { favoriteSongIds, toggleFavorite } = useFavoriteSongAction();
    const [openMenuSongId, setOpenMenuSongId] = React.useState(null);
    const activeMenuAnchorRef = React.useRef(null);
    const [saveFormOpen, setSaveFormOpen] = React.useState(false);
    const [savePlaylistName, setSavePlaylistName] = React.useState('');
    const [savingPlaylist, setSavingPlaylist] = React.useState(false);
    const [savePlaylistError, setSavePlaylistError] = React.useState('');
    const saveInputRef = React.useRef(null);
    const saveRequestKeyRef = React.useRef('');
    const saveableQueue = React.useMemo(() => extractSaveableQueueTrackIds(playlist), [playlist]);
    const showQueueSource = React.useMemo(() => listHasMixedSources(playlist), [playlist]);
    useSourceAvailabilityRevision();

    const { mounted, visible, onPanelTransitionEnd } = useDrawerTransition(isPlaylistOpen);
    const closeButtonRef = React.useRef(null);
    const previousFocusRef = React.useRef(null);
    const queueScrollRef = React.useRef(null);
    const activeRowRef = React.useRef(null);
    const queuePositionFrameRef = React.useRef(null);
    const positionedForOpenRef = React.useRef(false);
    const prevPlaylistLengthRef = React.useRef(playlist.length);
    const [newlyAddedCutoff, setNewlyAddedCutoff] = React.useState(null);

    React.useEffect(() => {
        if (playlist.length > prevPlaylistLengthRef.current) {
            setNewlyAddedCutoff(prevPlaylistLengthRef.current);
            if (prevPlaylistLengthRef.current > 0 && queueScrollRef.current) {
                const container = queueScrollRef.current;
                container.scrollTo({
                    top: container.scrollTop + 180,
                    behavior: 'smooth',
                });
            }
            const timer = setTimeout(() => {
                setNewlyAddedCutoff(null);
            }, 1200);
            prevPlaylistLengthRef.current = playlist.length;
            return () => clearTimeout(timer);
        }
        prevPlaylistLengthRef.current = playlist.length;
    }, [playlist.length]);
    const {
        dragState,
        beginPointerDrag,
        clearDrag,
        getRowStyle,
    } = useVerticalReorderDrag({
        items: playlist,
        scrollRef: queueScrollRef,
        getRow: (handle) => handle.closest('.queue-row'),
        getRowStride: (row) => {
            if (!row) return 62;
            return (row.offsetHeight || 56) + 6;
        },
        onCommit: ({ fromIndex, toIndex }) => reorderPlaylist(fromIndex, toIndex),
        edgeThreshold: 48,
        edgeMaxSpeed: 16,
    });
    const handleManualRoamAppend = () => randomRoam.actions.appendFromQueue?.();

    React.useEffect(() => {
        if (!isPlaylistOpen) {
            clearDrag();
            setOpenMenuSongId(null);
            setSaveFormOpen(false);
            setSavePlaylistError('');
        }
    }, [clearDrag, isPlaylistOpen]);

    React.useEffect(() => {
        if (saveFormOpen) {
            requestAnimationFrame(() => {
                saveInputRef.current?.focus();
                saveInputRef.current?.select?.();
            });
        }
    }, [saveFormOpen]);

    const openSaveQueueForm = () => {
        setSavePlaylistName(t("播放队列 {p0}", { p0: formatDefaultQueueTimestamp() }).slice(0, MAX_QUEUE_PLAYLIST_NAME_LENGTH));
        setSavePlaylistError('');
        saveRequestKeyRef.current = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? `queue_${crypto.randomUUID().replaceAll('-', '')}`
            : `queue_${Date.now().toString(36)}`;
        setSaveFormOpen(true);
    };

    const handleSaveQueueSubmit = async (event) => {
        event.preventDefault();
        if (savingPlaylist) return;
        if (!validateQueuePlaylistName(savePlaylistName)) {
            setSavePlaylistError(t("请输入歌单名称"));
            return;
        }
        if (saveableQueue.trackIds.length === 0) {
            setSavePlaylistError(t("当前队列没有可保存的曲目"));
            return;
        }
        setSavingPlaylist(true);
        setSavePlaylistError('');
        try {
            const saved = await saveQueueAsPlaylist({
                name: savePlaylistName,
                playlist,
                idempotencyKey: saveRequestKeyRef.current,
                createPlaylist: (input) => accountPlaylistsStore.getState().createPlaylist(input),
            });
            setSaveFormOpen(false);
            setSavePlaylistName('');
            showToast(t("已存为歌单「{p0}」（{p1} 首）", { p0: saved.name, p1: saved.savedCount }));
        } catch (error) {
            setSavePlaylistError(error?.message || t("保存歌单失败，请稍后重试"));
        } finally {
            setSavingPlaylist(false);
        }
    };
    React.useEffect(() => {
        if (isPlaylistOpen && mounted) {
            previousFocusRef.current = document.activeElement;
            requestAnimationFrame(() => closeButtonRef.current?.focus());
        } else if (previousFocusRef.current instanceof HTMLElement) {
            previousFocusRef.current.focus();
            previousFocusRef.current = null;
        }
    }, [isPlaylistOpen, mounted]);

    React.useEffect(() => {
        if (!isPlaylistOpen) return undefined;
        const handleEscape = (event) => {
            if (event.key !== 'Escape') return;
            if (saveFormOpen) {
                setSaveFormOpen(false);
                setSavePlaylistError('');
                return;
            }
            if (openMenuSongId) {
                setOpenMenuSongId(null);
                return;
            }
            setIsPlaylistOpen(false);
        };
        window.addEventListener('keydown', handleEscape);
        return () => window.removeEventListener('keydown', handleEscape);
    }, [isPlaylistOpen, openMenuSongId, saveFormOpen, setIsPlaylistOpen]);

    React.useEffect(() => {
        if (!isPlaylistOpen) {
            positionedForOpenRef.current = false;
            if (queuePositionFrameRef.current !== null) {
                cancelAnimationFrame(queuePositionFrameRef.current);
                queuePositionFrameRef.current = null;
            }
            return undefined;
        }
        if (!mounted || positionedForOpenRef.current || !queueScrollRef.current) return undefined;

        queuePositionFrameRef.current = requestAnimationFrame(() => {
            const container = queueScrollRef.current;
            if (!container) return;

            const activeRow = activeRowRef.current;
            let top = 0;
            if (activeRow) {
                const containerRect = container.getBoundingClientRect();
                const activeRowRect = activeRow.getBoundingClientRect();
                const itemTop = container.scrollTop + activeRowRect.top - containerRect.top;
                top = getCenteredQueueScrollTop({
                    itemTop,
                    itemHeight: activeRowRect.height,
                    viewportHeight: container.clientHeight,
                    scrollHeight: container.scrollHeight,
                });
            }

            container.scrollTo({ top, behavior: 'auto' });
            positionedForOpenRef.current = true;
            queuePositionFrameRef.current = null;
        });

        return () => {
            if (queuePositionFrameRef.current !== null) {
                cancelAnimationFrame(queuePositionFrameRef.current);
                queuePositionFrameRef.current = null;
            }
        };
    }, [currentSong?.id, isPlaylistOpen, mounted, playlist.length]);

    return (
        <DrawerFrame
            visible={visible}
            hidden={!mounted && !isPlaylistOpen}
            isFullScreen={isFullScreen}
            labelledBy="playlist-drawer-title"
            onClose={() => setIsPlaylistOpen(false)}
            onPanelTransitionEnd={onPanelTransitionEnd}
            panelClassName="sm:w-[380px]"
        >
            {(mounted || isPlaylistOpen) && (
            <>
            {/* 遮罩 */}

            {/* 抽屉面板 - 右侧滑入 */}
                
                {/* 当前播放队列 */}
                <div className="theme-drawer__header px-4 py-3 border-b border-current/10">
                    <div className="w-full flex items-center justify-between gap-2">
                        <div className="min-w-0">
                            <h2 id="playlist-drawer-title" className="flex items-center gap-2 text-sm font-semibold text-[var(--ink)]">
                                <ListMusic size={17} aria-hidden="true" />{' '}{t("当前播放")}{' '}<span className="text-xs text-[var(--muted)]">({playlist.length})</span>
                            </h2>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                            <button
                                ref={closeButtonRef}
                                aria-label={t("关闭播放列表")}
                                onClick={() => setIsPlaylistOpen(false)}
                                className="theme-drawer__close !w-8 !h-8 !min-w-[32px] !min-h-[32px] !rounded-xl !border-transparent !bg-transparent flex items-center justify-center text-[var(--muted)] hover:text-[var(--ink)] hover:!bg-current/10 transition-all shrink-0 cursor-pointer"
                            >
                                <X size={15} strokeWidth={2.2} />
                            </button>
                        </div>
                    </div>
                </div>

                <>
                        {/* 歌曲列表 */}
                        <div ref={queueScrollRef} className="flex-1 overflow-y-auto custom-scrollbar p-3">
                            {playlist.length === 0 ? (
                                <div className="theme-empty text-center py-20 flex flex-col items-center justify-center">
                                    <ListMusic size={48} className="mx-auto mb-4 opacity-30" strokeWidth={1} />
                                    <p className="text-sm text-[var(--muted)] mb-3">{t("列表是空的")}</p>
                                    {randomRoam.available && <button
                                        type="button"
                                        onClick={handleManualRoamAppend}
                                        disabled={randomRoam.status === 'loading'}
                                        className="inline-flex items-center justify-center px-4 py-2 rounded-xl bg-[var(--accent)] text-[var(--accent-contrast,white)] text-xs font-semibold hover:opacity-90 transition-all cursor-pointer shadow-sm disabled:opacity-50"
                                    >
                                        <span>{randomRoam.status === 'loading' ? t("正在载入漫游歌曲…") : t("开启随机漫游 ({p0} 首)", { p0: (randomRoam.batchSize || 10) })}</span>
                                    </button>}
                                    {randomRoam.status === 'loading' && (
                                        <div className="mt-6 w-full max-w-xs animate-roam-loading-expand space-y-2 text-left">
                                            {[1, 2].map((n) => (
                                                <div
                                                    key={`empty-skeleton-${n}`}
                                                    className="relative overflow-hidden flex items-center gap-3 p-2 rounded-xl bg-black/5 dark:bg-white/5 border border-black/5 dark:border-white/5"
                                                >
                                                    <div className="absolute inset-0 -translate-x-full animate-roam-shimmer bg-gradient-to-r from-transparent via-white/10 dark:via-white/5 to-transparent pointer-events-none" />
                                                    <div className="w-9 h-9 rounded-lg bg-black/10 dark:bg-white/10 shrink-0 flex items-center justify-center text-current/30">
                                                        <Disc size={16} className="animate-spin-slow opacity-40" />
                                                    </div>
                                                    <div className="flex-1 space-y-1.5 py-0.5">
                                                        <div className="h-3 bg-black/15 dark:bg-white/15 rounded-md w-3/5" />
                                                        <div className="h-2 bg-black/10 dark:bg-white/10 rounded-md w-2/5" />
                                                    </div>
                                                </div>
                                            ))}
                                        </div>
                                    )}
                                </div>
                            ) : (
                                <div className="flex flex-col gap-1.5">
                                    {playlist.map((song, index) => {
                                        const isActive = currentSong?.id === song.id;
                                        const songPlayable = isPlayableSong(song);
                                        const isDraggingCard = Boolean(dragState && !dragState.settling && index === dragState.startIndex);
                                        const isNewlyAdded = newlyAddedCutoff !== null && index >= newlyAddedCutoff && !isDraggingCard;

                                        return (
                                            <div
                                                key={song.id}
                                                ref={isActive ? activeRowRef : null}
                                                data-song-id={song.id}
                                                style={{
                                                    ...getRowStyle(index),
                                                    ...(isNewlyAdded ? {
                                                        animationDelay: `${Math.min(index - newlyAddedCutoff, 8) * 40}ms`,
                                                    } : {}),
                                                }}
                                                className={`queue-row group relative flex items-center gap-3 rounded-xl p-2 transition-colors ${
                                                    isActive ? 'is-active' : ''
                                                } ${songPlayable ? '' : 'opacity-55'} ${isDraggingCard ? 'is-drag-active' : ''} ${
                                                    isNewlyAdded ? 'animate-roam-song-enter' : ''
                                                }`}
                                            >
                                                {/* 封面与播放态指示 */}
                                                <button type="button" tabIndex={-1} aria-hidden="true"
                                                    disabled={!songPlayable}
                                                    onClick={() => { if (songPlayable) playSong(song); }}
                                                    className={`relative h-10 w-10 shrink-0 overflow-hidden rounded-lg bg-current/10 ${songPlayable ? 'cursor-pointer' : 'cursor-default'}`}
                                                >
                                                    <LazyImage
                                                        src={song.cover_url || '/placeholder-album.svg'}
                                                        alt={song.title}
                                                        className="h-full w-full object-cover"
                                                    />
                                                    {isActive && (
                                                        <div className="queue-row__overlay absolute inset-0 flex items-center justify-center">
                                                            <div className="flex items-end gap-0.5 h-3">
                                                                <span className={`w-0.5 bg-white rounded-full ${isPlaying ? 'animate-bounce' : 'h-2'}`} style={{ animationDuration: '0.6s' }} />
                                                                <span className={`w-0.5 bg-white rounded-full ${isPlaying ? 'animate-bounce' : 'h-3'}`} style={{ animationDuration: '0.8s', animationDelay: '0.2s' }} />
                                                                <span className={`w-0.5 bg-white rounded-full ${isPlaying ? 'animate-bounce' : 'h-1.5'}`} style={{ animationDuration: '0.7s', animationDelay: '0.4s' }} />
                                                            </div>
                                                        </div>
                                                    )}
                                                </button>

                                                {/* 歌曲信息 */}
                                                <button type="button"
                                                    disabled={!songPlayable}
                                                    onClick={() => { if (songPlayable) playSong(song); }}
                                                    aria-label={t("播放 {p0} - {p1}", { p0: song.title, p1: song.artist })}
                                                    aria-current={isActive ? 'true' : undefined}
                                                    className={`min-w-0 flex-1 rounded-lg text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)] ${songPlayable ? 'cursor-pointer' : 'cursor-default'}`}
                                                >
                                                    <div className="flex items-center gap-1.5">
                                                        <p className="queue-row__title truncate text-sm font-medium">{song.title}</p>
                                                        <QualityBadge song={song} />
                                                    </div>
                                                    <p className="queue-row__artist truncate text-xs">{[song.artist, showQueueSource ? trackSourceLabel(song) : ''].filter(Boolean).join(' · ')}</p>
                                                </button>

                                                {/* 移出播放列表按钮 */}
                                                <button
                                                    type="button"
                                                    onClick={(e) => {
                                                        e.stopPropagation();
                                                        removePlaylistSong(index);
                                                    }}
                                                    className="queue-row__action queue-row__remove z-[2] p-1.5 rounded-lg text-current/50 hover:text-red-400 hover:bg-current/10 transition-colors flex-shrink-0"
                                                    title={t("从播放列表移出")}
                                                    aria-label={t("从播放列表移出 {p0}", { p0: (song.title) })}
                                                >
                                                    <X size={15} />
                                                </button>

                                                {/* 更多操作菜单 */}
                                                <button
                                                    type="button"
                                                    onClick={(e) => {
                                                        e.stopPropagation();
                                                        const targetId = String(song.id);
                                                        if (openMenuSongId === targetId) {
                                                            setOpenMenuSongId(null);
                                                        } else {
                                                            activeMenuAnchorRef.current = e.currentTarget;
                                                            setOpenMenuSongId(targetId);
                                                        }
                                                    }}
                                                    aria-haspopup="menu"
                                                    aria-expanded={openMenuSongId === String(song.id)}
                                                    className={`queue-row__action relative z-[2] opacity-50 group-hover:opacity-100 focus:opacity-100 p-1.5 rounded-lg text-current/60 hover:text-[var(--ink)] hover:bg-current/10 transition-all flex-shrink-0 ${openMenuSongId === String(song.id) ? '!opacity-100 text-[var(--accent)]' : ''}`}
                                                    title={t("歌曲选项")}
                                                    aria-label={t("歌曲选项：{p0}", { p0: song.title })}
                                                >
                                                    <MoreVertical size={15} />
                                                </button>
                                                {openMenuSongId === String(song.id) && (
                                                    <SongActionsMenu
                                                        song={song}
                                                        anchorRef={activeMenuAnchorRef}
                                                        onClose={() => setOpenMenuSongId(null)}
                                                        isLiked={favoriteSongIds.has(String(song.id))}
                                                        onToggleLiked={toggleFavorite}
                                                        onInsertNext={songPlayable ? insertNextWithFeedback : undefined}
                                                        onAddToPlaylist={(target, event) => {
                                                            event?.stopPropagation();
                                                            openAddToPlaylist(target);
                                                        }}
                                                        onRemove={() => removePlaylistSong(index)}
                                                        removeLabel={t("从播放队列移除")}
                                                    />
                                                )}

                                                {/* 拖拽手柄 */}
                                                {playlist.length > 1 && (
                                                    <button
                                                        type="button"
                                                        onPointerDown={(event) => {
                                                            event.stopPropagation();
                                                            beginPointerDrag(song.id, index, event);
                                                        }}
                                                        onKeyDown={event => {
                                                            const destination = event.key === 'ArrowUp' ? index - 1 : event.key === 'ArrowDown' ? index + 1 : null;
                                                            if (destination === null) return;
                                                            event.preventDefault();
                                                            event.stopPropagation();
                                                            if (destination >= 0 && destination < playlist.length) reorderPlaylist(index, destination);
                                                        }}
                                                        className="queue-row__drag relative z-[2] flex-shrink-0 touch-none select-none"
                                                        title={t("拖拽或用上下方向键调整排序")}
                                                        aria-label={t("调整 {p0} 排序，使用上下方向键移动", { p0: song.title })}
                                                    >
                                                        <GripVertical size={16} />
                                                    </button>
                                                )}
                                            </div>
                                        );
                                    })}

                                    {/* 歌曲队列尾部手动补充按钮与加载骨架过渡 */}
                                    <div className="pt-3 pb-2 px-1 space-y-3">
                                        {randomRoam.status === 'loading' && (
                                            <div className="animate-roam-loading-expand space-y-2 rounded-2xl bg-[var(--surface-raised)]/90 border border-[var(--line)] p-3 backdrop-blur-md shadow-xs">
                                                {/* 动态微型均衡器与状态提示 */}
                                                <div className="flex items-center justify-between text-xs text-[var(--accent)] font-medium px-1">
                                                    <span className="flex items-center gap-2">
                                                        <span className="relative flex h-2 w-2">
                                                            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[var(--accent)] opacity-75" />
                                                            <span className="relative inline-flex rounded-full h-2 w-2 bg-[var(--accent)]" />
                                                        </span>
                                                        <span>{t("正在漫游探索新歌…")}</span>
                                                    </span>
                                                    <div className="flex items-end gap-0.5 h-3">
                                                        <span className="w-0.5 h-2 bg-[var(--accent)] rounded-full animate-bounce" style={{ animationDuration: '0.6s' }} />
                                                        <span className="w-0.5 h-3 bg-[var(--accent)] rounded-full animate-bounce" style={{ animationDuration: '0.8s', animationDelay: '0.2s' }} />
                                                        <span className="w-0.5 h-1.5 bg-[var(--accent)] rounded-full animate-bounce" style={{ animationDuration: '0.7s', animationDelay: '0.4s' }} />
                                                    </div>
                                                </div>

                                                {/* 发光流光占位卡片 */}
                                                <div className="space-y-1.5">
                                                    {[1, 2].map((n) => (
                                                        <div
                                                            key={`roam-skeleton-${n}`}
                                                            className="relative overflow-hidden flex items-center gap-3 p-2 rounded-xl bg-black/5 dark:bg-white/5 border border-black/5 dark:border-white/5"
                                                        >
                                                            <div className="absolute inset-0 -translate-x-full animate-roam-shimmer bg-gradient-to-r from-transparent via-white/10 dark:via-white/5 to-transparent pointer-events-none" />
                                                            <div className="w-9 h-9 rounded-lg bg-black/10 dark:bg-white/10 shrink-0 flex items-center justify-center text-current/30">
                                                                <Disc size={16} className="animate-spin-slow opacity-40" />
                                                            </div>
                                                            <div className="flex-1 space-y-1.5 py-0.5">
                                                                <div className="h-3 bg-black/15 dark:bg-white/15 rounded-md w-3/5" />
                                                                <div className="h-2 bg-black/10 dark:bg-white/10 rounded-md w-2/5" />
                                                            </div>
                                                        </div>
                                                    ))}
                                                </div>
                                            </div>
                                        )}
                                        {randomRoam.available && <button
                                            type="button"
                                            onClick={handleManualRoamAppend}
                                            disabled={randomRoam.status === 'loading'}
                                            className="w-full py-2.5 px-4 rounded-xl border border-[var(--line)] hover:border-[var(--accent)]/50 bg-[var(--surface-raised)] hover:bg-[var(--surface)] text-[var(--ink)] hover:text-[var(--accent)] text-xs font-semibold flex items-center justify-center gap-2 shadow-xs transition-all cursor-pointer disabled:opacity-60 active:scale-[0.99]"
                                        >
                                            {randomRoam.status === 'loading' ? (
                                                <span className="flex items-center gap-2">
                                                    <Loader2 size={14} className="animate-spin text-[var(--accent)] shrink-0" />
                                                    <span>{t("正在补充漫游歌曲…")}</span>
                                                </span>
                                            ) : (
                                                <span className="flex items-center gap-2">
                                                    <Compass size={14} className="text-[var(--accent)] shrink-0" />
                                                    <span>{t("漫游补充 {p0} 首歌曲", { p0: (randomRoam.batchSize || 10) })}</span>
                                                </span>
                                            )}
                                        </button>}
                                    </div>
                                </div>
                            )}
                        </div>

                        {/* 队列一键存为歌单内联表单 */}
                        {saveFormOpen && authenticated && playlist.length > 0 && (
                            <form
                                onSubmit={handleSaveQueueSubmit}
                                className="px-4 py-3 border-t border-[var(--line)] bg-[var(--surface-raised)]/95 space-y-2"
                            >
                                <div className="flex items-center justify-between gap-2">
                                    <label htmlFor="queue-save-playlist-name" className="text-xs font-semibold text-[var(--ink)]">
                                        {t("将当前播放队列存为个人歌单")}
                                    </label>
                                    <span className="text-[11px] text-[var(--muted)]">
                                        {saveableQueue.trackIds.length}
                                    </span>
                                </div>
                                <input
                                    id="queue-save-playlist-name"
                                    ref={saveInputRef}
                                    type="text"
                                    value={savePlaylistName}
                                    maxLength={MAX_QUEUE_PLAYLIST_NAME_LENGTH}
                                    disabled={savingPlaylist}
                                    onChange={(e) => {
                                        setSavePlaylistName(e.target.value);
                                        if (savePlaylistError) setSavePlaylistError('');
                                    }}
                                    placeholder={t("输入新歌单名称")}
                                    className="w-full rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 py-2 text-xs text-[var(--ink)] placeholder:text-[var(--muted)] focus:border-[var(--accent)] focus:outline-none"
                                />
                                {saveableQueue.truncatedCount > 0 && (
                                    <p className="text-[11px] text-[var(--muted)]">
                                        {t("队列超出上限，将保存前 {p0} 首不重复曲目", { p0: MAX_QUEUE_PLAYLIST_TRACKS })}
                                    </p>
                                )}
                                {savePlaylistError && (
                                    <p role="alert" className="text-[11px] text-red-400">
                                        {savePlaylistError}
                                    </p>
                                )}
                                <div className="flex items-center justify-end gap-2 pt-0.5">
                                    <button
                                        type="button"
                                        disabled={savingPlaylist}
                                        onClick={() => {
                                            setSaveFormOpen(false);
                                            setSavePlaylistError('');
                                        }}
                                        className="px-3 py-1.5 rounded-lg text-xs text-[var(--muted)] hover:text-[var(--ink)] hover:bg-current/10 transition-colors cursor-pointer disabled:opacity-50"
                                    >
                                        {t("取消")}
                                    </button>
                                    <button
                                        type="submit"
                                        disabled={savingPlaylist || saveableQueue.trackIds.length === 0}
                                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[var(--accent)] text-[var(--accent-contrast,white)] text-xs font-semibold hover:opacity-90 transition-opacity cursor-pointer disabled:opacity-50"
                                    >
                                        {savingPlaylist && <Loader2 size={12} className="animate-spin" aria-hidden="true" />}
                                        <span>{savingPlaylist ? t("正在保存…") : t("保存")}</span>
                                    </button>
                                </div>
                            </form>
                        )}

                        {/* 底部 - 队尾续播、存为歌单与清空按钮 */}
                        <div className="theme-drawer__footer px-4 py-3.5 pb-[max(16px,env(safe-area-inset-bottom))] flex items-center justify-between gap-2 min-h-[64px] bg-[var(--surface-raised)]/90 backdrop-blur-md border-t border-[var(--line)]">
                            {/* 续播漫游开关 */}
                            {QueueFooter && <QueueFooter authenticated={authenticated} actions={randomRoam.actions} />}

                            <div className="ml-auto flex items-center gap-2 shrink-0">
                                {authenticated && saveableQueue.trackIds.length > 0 && (
                                    <button
                                        type="button"
                                        onClick={() => (saveFormOpen ? setSaveFormOpen(false) : openSaveQueueForm())}
                                        aria-expanded={saveFormOpen}
                                        aria-label={t("将当前播放队列存为个人歌单")}
                                        title={t("将当前播放队列存为个人歌单")}
                                        className="inline-flex items-center gap-1.5 h-11 px-3 rounded-xl border border-[var(--line)] bg-[var(--surface)] hover:border-[var(--accent)]/50 text-xs font-medium text-[var(--ink)] hover:text-[var(--accent)] transition-colors cursor-pointer"
                                    >
                                        <ListPlus size={15} strokeWidth={1.85} aria-hidden="true" focusable="false" />
                                        <span>{t("存为歌单")}</span>
                                    </button>
                                )}

                                {/* 清空列表按钮 */}
                                <button
                                    type="button"
                                    onClick={clearPlaylist}
                                    aria-label={t("清空当前播放队列")}
                                    className="theme-drawer__danger flex h-11 w-11 items-center justify-center cursor-pointer shrink-0"
                                    title={t("清空当前播放队列")}
                                >
                                    <Trash2 size={16} strokeWidth={1.75} aria-hidden="true" focusable="false" />
                                </button>
                            </div>
                        </div>
                </>
            </>
            )}
        </DrawerFrame>
    );
};
