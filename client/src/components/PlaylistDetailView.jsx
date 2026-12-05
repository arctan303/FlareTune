import { t } from '../i18n/index.js';
import React from 'react';
import {
    ArrowUpDown,
    CheckSquare,
    ChevronRight,
    Disc3,
    ListPlus,
    Loader2,
    MessageCircle,
    Pause,
    Pencil,
    Play,
    RefreshCw,
    Save,
    Shuffle,
    Trash2,
    X,
} from 'lucide-react';
import usePlaylistEditor from '../hooks/usePlaylistEditor.js';
import LazyImage from './LazyImage';
import PlaylistEditableTracks from './PlaylistEditableTracks.jsx';
import PageBackButton from './PageBackButton.jsx';
import PlaylistCover from './PlaylistCover';
import BatchSongBar from './catalog/BatchSongBar.jsx';
import DetailMoreMenu from './catalog/DetailMoreMenu.jsx';
import {
    cleanPlaylistDescription,
    PendingPlaylistDetail,
    PlaylistDescriptionDrawer,
} from './PlaylistDetailSupport.jsx';
import TrackRow from './TrackRow';
import UserImageEditor from './UserImageEditor.jsx';
import { accountPlaylistsStore } from '../accountPlaylists.js';
import { localizeLibraryPlaylist } from '../constants/roamLanguages.js';
import { enqueueWithFeedback, playShuffledWithFeedback } from '../services/playerActions.js';
import { usePlayHistoryStore } from '../store/usePlayHistoryStore.js';
import { usePlayerStore } from '../store/usePlayerStore.js';
import { showToast } from '../store/useUIStore.js';

const PLAYLIST_VIEW_SORTS = [
    { key: 'default', label: '默认顺序' },
    { key: 'title', label: '按歌名' },
    { key: 'artist', label: '按歌手' },
    { key: 'duration', label: '按时长' },
    { key: 'reverse', label: '倒序' },
];

export default function PlaylistDetailView({
    isViewingPlaylist,
    loadState,
    leaving,
    playlist: sourcePlaylist,
    playlistInfo: sourcePlaylistInfo,
    playlistSongs,
    invalidSongCount,
    ambientCoverUrl,
    songsMap,
    currentSong,
    isPlaying,
    isPersonalPlaylist,
    showFavoriteAction,
    headingRef,
    onClose,
    onRetry,
    onPlaySong,
    onToggleLiked,
    isSongLiked,
    onInsertNext,
    onAddToPlaylist,
    onOpenAssistant,
    assistantAvailable = false,
    onOpenSearch,
    onLoadMoreLibrarySongs,
    onChangeLibrarySort,
    onRefreshDailyRecommend,
    isRefreshingDailyRecommend,
    isDailyRecommendCoolingDown,
    dailyRecommendationError,
}) {
    const { playlist, info: playlistInfo } = localizeLibraryPlaylist(sourcePlaylist, sourcePlaylistInfo);
    const isDailyRecommend = playlist?.id === 'daily-recommend';
    const isLibraryCategory = playlist?.type === 'library';
    const pagination = playlist?.pagination;
    const currentSort = pagination?.sort || playlist?.sort || 'desc';
    const [isLoadingMore, setIsLoadingMore] = React.useState(false);
    const [isSorting, setIsSorting] = React.useState(false);

    const handleLoadMore = async () => {
        if (!onLoadMoreLibrarySongs || isLoadingMore || isSorting) return;
        setIsLoadingMore(true);
        try {
            await onLoadMoreLibrarySongs();
        } finally {
            setIsLoadingMore(false);
        }
    };

    const handleSortChange = async (sort) => {
        if (!onChangeLibrarySort || isSorting || sort === currentSort) return;
        setIsSorting(true);
        try {
            await onChangeLibrarySort(sort);
        } finally {
            setIsSorting(false);
        }
    };

    const [isDescriptionOpen, setIsDescriptionOpen] = React.useState(false);
    const [viewSort, setViewSort] = React.useState('default');
    const [isSelecting, setIsSelecting] = React.useState(false);
    const [selectedIds, setSelectedIds] = React.useState(() => new Set());
    const [isBatchRemoving, setIsBatchRemoving] = React.useState(false);

    React.useEffect(() => {
        setViewSort('default');
        setIsSelecting(false);
        setSelectedIds(new Set());
    }, [playlist?.id]);

    const sortedSongs = React.useMemo(() => {
        if (!Array.isArray(playlistSongs) || viewSort === 'default') return playlistSongs || [];
        const copy = [...playlistSongs];
        if (viewSort === 'title') {
            copy.sort((a, b) => String(a.title || '').localeCompare(String(b.title || '')));
        } else if (viewSort === 'artist') {
            copy.sort((a, b) => String(a.artist || '').localeCompare(String(b.artist || '')));
        } else if (viewSort === 'duration') {
            copy.sort((a, b) => (Number(b.duration) || 0) - (Number(a.duration) || 0));
        } else if (viewSort === 'reverse') {
            copy.reverse();
        }
        return copy;
    }, [playlistSongs, viewSort]);

    const playbackCollectionKey = usePlayerStore((state) => state.playbackCollectionKey);
    const collectionKey = playlist?.id ? `playlist:${playlist.source || ''}:${playlist.id}` : null;
    const isPlaylistActive = Boolean(collectionKey && currentSong && playbackCollectionKey === collectionKey
        && sortedSongs.some((song) => String(song.id) === String(currentSong.id)));
    const isPlaylistPlaying = isPlaylistActive && isPlaying;

    const recordPlaylistHistory = React.useCallback(() => {
        if (!playlist?.id || isDailyRecommend) return;
        usePlayHistoryStore.getState().recordCollectionPlay({
            id: playlist.id,
            kind: 'playlist',
            source: playlist.source || (isPersonalPlaylist ? 'member' : 'system'),
            title: playlist.kind === 'favorite' ? t('我的收藏') : playlist.name,
            coverUrl: ambientCoverUrl || playlist.customCoverUrl || '',
            songCount: playlistSongs.length,
        });
    }, [ambientCoverUrl, isDailyRecommend, isPersonalPlaylist, playlist, playlistSongs.length]);

    const handlePlayAll = () => {
        if (!sortedSongs.length) return;
        recordPlaylistHistory();
        onPlaySong(sortedSongs[0], sortedSongs, { collectionKey });
    };

    const handlePrimaryPlay = () => {
        if (isPlaylistActive) {
            usePlayerStore.getState().togglePlay();
            return;
        }
        handlePlayAll();
    };

    const handleShuffle = (event) => {
        if (!sortedSongs.length) return;
        recordPlaylistHistory();
        playShuffledWithFeedback(sortedSongs, event, { collectionKey });
    };

    const toggleSelectSong = (song) => {
        const key = String(song.id);
        setSelectedIds((prev) => {
            const next = new Set(prev);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            return next;
        });
    };

    const handleRemoveSongs = async (targetSongs) => {
        if (!isPersonalPlaylist || !playlist?.id || !targetSongs.length || isBatchRemoving) return false;
        const isFav = playlist.kind === 'favorite';
        if (targetSongs.length > 1) {
            const confirmMsg = isFav
                ? t('确定要取消收藏选中的 {p0} 首歌曲吗？', { p0: targetSongs.length })
                : t('确定要从歌单移出选中的 {p0} 首歌曲吗？', { p0: targetSongs.length });
            if (typeof window !== 'undefined' && !window.confirm(confirmMsg)) return false;
        }
        setIsBatchRemoving(true);
        try {
            const currentState = accountPlaylistsStore.getState();
            const currentDetail = currentState.details[playlist.id] || currentState.playlists.find((p) => p.id === playlist.id);
            const revision = currentDetail?.revision ?? playlist.revision ?? 1;
            await currentState.removeSongs(playlist.id, targetSongs.map((s) => String(s.id)), revision);
            showToast(isFav
                ? t('已取消收藏 {p0} 首歌曲', { p0: targetSongs.length })
                : t('已从歌单移出 {p0} 首歌曲', { p0: targetSongs.length }));
            setIsSelecting(false);
            setSelectedIds(new Set());
            return true;
        } catch (error) {
            if (error?.status === 409) {
                await accountPlaylistsStore.getState().loadDetail(playlist.id).catch(() => {});
            }
            showToast(error?.message || t('移出歌曲失败，请稍后重试'));
            return false;
        } finally {
            setIsBatchRemoving(false);
        }
    };

    const {
        isEditing,
        draftName,
        setDraftName,
        draftDescription,
        setDraftDescription,
        draftSongs,
        isSaving,
        errorMsg,
        dragState,
        handleStartEdit,
        handleCancelEdit,
        handleSaveAll,
        handleDeletePlaylist,
        moveSong,
        removeSongFromDraft,
        beginPointerDrag,
        movePointerDrag,
        finishPointerDrag,
    } = usePlaylistEditor({ playlist, playlistInfo, playlistSongs, onClose });

    const sortMenuItems = isLibraryCategory ? [
        { key: 'desc', label: t('最新收录'), checked: currentSort === 'desc', disabled: isSorting, onClick: () => handleSortChange('desc') },
        { key: 'asc', label: t('最早收录'), checked: currentSort === 'asc', disabled: isSorting, onClick: () => handleSortChange('asc') },
    ] : PLAYLIST_VIEW_SORTS.map((opt) => ({
        key: opt.key,
        label: t(opt.label),
        checked: viewSort === opt.key,
        onClick: () => setViewSort(opt.key),
    }));

    const moreMenuItems = [
        sortedSongs.length > 0 && { key: 'play', label: t('播放全部'), icon: Play, onClick: handlePlayAll },
        sortedSongs.length > 0 && { key: 'shuffle', label: t('随机播放'), icon: Shuffle, onClick: handleShuffle },
        sortedSongs.length > 0 && { key: 'enqueue', label: t('加入播放队列'), icon: ListPlus, onClick: (e) => enqueueWithFeedback(sortedSongs, e) },
        isDailyRecommend && onRefreshDailyRecommend && {
            key: 'refresh',
            label: isRefreshingDailyRecommend ? t('刷新中…') : t('换一批'),
            icon: RefreshCw,
            disabled: isRefreshingDailyRecommend || isDailyRecommendCoolingDown,
            onClick: onRefreshDailyRecommend,
        },
        sortedSongs.length > 0 && {
            key: 'select',
            label: isSelecting ? t('退出多选') : t('多选管理'),
            icon: CheckSquare,
            onClick: () => { setIsSelecting((prev) => !prev); setSelectedIds(new Set()); },
        },
        isPersonalPlaylist && {
            key: 'edit',
            label: playlist?.kind === 'favorite' ? t('调整顺序') : t('编辑歌单'),
            icon: Pencil,
            onClick: () => { setIsSelecting(false); setSelectedIds(new Set()); handleStartEdit(); },
        },
        isPersonalPlaylist && playlist?.kind === 'regular' && { key: 'div-danger', divider: true },
        isPersonalPlaylist && playlist?.kind === 'regular' && {
            key: 'delete',
            label: t('删除歌单'),
            icon: Trash2,
            danger: true,
            onClick: handleDeletePlaylist,
        },
    ];

    return (
        <>
            {!isViewingPlaylist && <PendingPlaylistDetail loadState={loadState} onClose={onClose} onRetry={onRetry} headingRef={headingRef} />}
            {isViewingPlaylist && (
                <div className={`app-page playlist-detail detail-page-shell pb-24 w-full ${leaving ? 'playlist-detail-leave' : 'playlist-detail-enter'}`}>
                        {/* 顶部导航栏：左返回，右排序 + 三点菜单 */}
                        <div className="detail-page-topbar">
                            <PageBackButton onClick={onClose} />
                            {!isEditing && (
                                <div className="detail-page-topbar__right">
                                    {sortedSongs.length > 1 && (
                                        <DetailMoreMenu
                                            icon={ArrowUpDown}
                                            label={t('排序方式')}
                                            items={sortMenuItems}
                                        />
                                    )}
                                    <DetailMoreMenu items={moreMenuItems} />
                                </div>
                            )}
                        </div>

                        {/* 宽屏双栏：左固定封面信息+双圆钮，右单列曲目列表 */}
                        <div className="detail-split-layout">
                            <aside className="detail-split-layout__aside">
                                <div className="detail-split-layout__cover playlist-masthead__cover relative overflow-hidden rounded-2xl bg-[var(--surface-raised)]">
                                    <PlaylistCover playlist={playlist} songsMap={songsMap} />
                                    {isPersonalPlaylist && playlist.source === 'member' && playlist.kind === 'regular' && isEditing && (
                                        <UserImageEditor
                                            variant="overlay"
                                            purpose="playlist"
                                            targetId={playlist.id}
                                            slot={{ url: playlist.customCoverUrl, revision: playlist.coverRevision ?? 0 }}
                                            onSaved={slot => accountPlaylistsStore.setState(state => ({
                                                playlists: state.playlists.map(p => p.id === playlist.id ? { ...p, customCoverUrl: slot.url, coverRevision: slot.revision } : p),
                                                details: { ...state.details, ...(state.details[playlist.id] ? { [playlist.id]: { ...state.details[playlist.id], customCoverUrl: slot.url, coverRevision: slot.revision } } : {}) },
                                            }))}
                                        />
                                    )}
                                </div>

                                <div className="detail-split-layout__copy">
                                    <p className="text-xs font-medium tracking-wide text-[var(--muted)]">
                                        {playlist.kind === 'favorite' ? t("私人精选") : t("歌单")}
                                    </p>

                                    {isEditing && playlist.kind !== 'favorite' ? (
                                        <div className="mt-2 text-left">
                                            <input
                                                type="text"
                                                value={draftName}
                                                onChange={(e) => setDraftName(e.target.value)}
                                                maxLength={40}
                                                placeholder={t("输入歌单名称 (1~40字)")}
                                                className="playlist-edit-title-input"
                                                aria-label={t("歌单名称")}
                                            />
                                            {errorMsg && <p className="text-xs text-red-500 font-medium mt-1">{t(errorMsg)}</p>}
                                        </div>
                                    ) : (
                                        <h3 ref={headingRef} tabIndex={-1} className="detail-split-layout__title mt-1.5 font-bold text-[var(--ink)] break-words leading-tight outline-none">
                                            {playlist.kind === 'favorite' ? t("我的收藏") : isDailyRecommend ? t("今日精选") : playlist.name}
                                        </h3>
                                    )}

                                    {isEditing && playlist.kind !== 'favorite' ? (
                                        <div className="mt-2.5 text-left">
                                            <textarea
                                                value={draftDescription}
                                                onChange={(e) => setDraftDescription(e.target.value)}
                                                maxLength={300}
                                                rows={3}
                                                placeholder={t("点击添加歌单简介 (选填，最多300字)...")}
                                                className="playlist-edit-desc-input"
                                                aria-label={t("歌单简介")}
                                            />
                                        </div>
                                    ) : (
                                        playlist.kind !== 'favorite' && playlistInfo?.description && (
                                            <div className="mt-2">
                                                <p onClick={() => setIsDescriptionOpen(true)} className="playlist-description line-clamp-2 text-xs sm:text-sm text-[var(--muted)] leading-relaxed cursor-pointer hover:text-[var(--ink)] transition-colors" title={t("点击查看完整歌单简介")}>
                                                    {cleanPlaylistDescription(playlistInfo.description)}
                                                </p>
                                                {(playlistInfo.description.length > 40 || playlistInfo.description.includes('\n')) && (
                                                    <button type="button" onClick={() => setIsDescriptionOpen(true)} className="mt-1 inline-flex items-center gap-0.5 text-xs font-semibold text-[color:var(--accent-strong)] hover:opacity-75 transition-opacity cursor-pointer">
                                                        {t("查看完整简介")}<ChevronRight size={13} />
                                                    </button>
                                                )}
                                            </div>
                                        )
                                    )}

                                    <p className="mt-2 text-xs text-[var(--muted)]">
                                        {playlistInfo?.createdAt && <>{playlistInfo.createdAt}{!isLibraryCategory && ' • '}</>}
                                        {!isLibraryCategory && (isEditing ? (
                                            <span>
                                                {t("当前")}{draftSongs.length}{t("首歌")}
                                                {playlist.kind !== 'favorite' && draftSongs.length !== playlistSongs.length && (
                                                    <span className="text-red-500 ml-1">{t("(已移出")}{playlistSongs.length - draftSongs.length}{t("首)")}</span>
                                                )}
                                            </span>
                                        ) : (
                                            t("{p0} 首歌", { p0: (playlistSongs.length + invalidSongCount) })
                                        ))}
                                    </p>

                                    {/* 外部高频控制区：查看态只留大播放+小随机两个纯图标圆钮 */}
                                    {isEditing ? (
                                        <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
                                            <button
                                                type="button"
                                                onClick={handleCancelEdit}
                                                disabled={isSaving}
                                                className="playlist-action-play secondary-button"
                                                aria-label={t("取消编辑")}
                                            >
                                                <X size={15} aria-hidden="true" />
                                                <span>{t("取消")}</span>
                                            </button>
                                            <button
                                                type="button"
                                                onClick={handleSaveAll}
                                                disabled={isSaving}
                                                className="playlist-action-play primary-button"
                                                aria-label={playlist.kind === 'favorite' ? t("保存收藏歌曲排序") : t("保存歌单修改")}
                                            >
                                                {isSaving ? <Loader2 size={15} className="animate-spin" aria-hidden="true" /> : <Save size={15} aria-hidden="true" />}
                                                <span>{t("保存")}</span>
                                            </button>
                                            {playlist.kind === 'regular' && (
                                                <button
                                                    type="button"
                                                    onClick={handleDeletePlaylist}
                                                    disabled={isSaving}
                                                    className="playlist-action-play text-red-500 hover:text-red-600 border border-red-200 dark:border-red-900/40 bg-[var(--surface)] hover:bg-red-50 dark:hover:bg-red-950/30"
                                                    title={t("删除歌单")}
                                                    aria-label={t("删除歌单")}
                                                >
                                                    <Trash2 size={15} aria-hidden="true" />
                                                    <span>{t("删除歌单")}</span>
                                                </button>
                                            )}
                                        </div>
                                    ) : sortedSongs.length > 0 ? (
                                        <div className="detail-icon-actions mt-5 justify-center">
                                            <button
                                                type="button"
                                                onClick={handlePrimaryPlay}
                                                className="detail-circle-btn detail-circle-btn--primary"
                                                title={isPlaylistPlaying ? t("暂停") : t("播放全部")}
                                                aria-label={isPlaylistPlaying ? t("暂停") : t("播放全部歌曲")}
                                            >
                                                {isPlaylistPlaying ? <Pause size={21} fill="currentColor" aria-hidden="true" /> : <Play size={21} fill="currentColor" className="ml-0.5" aria-hidden="true" />}
                                            </button>
                                            <button
                                                type="button"
                                                onClick={handleShuffle}
                                                className="detail-circle-btn detail-circle-btn--secondary"
                                                title={t("随机播放")}
                                                aria-label={t("随机播放")}
                                            >
                                                <Shuffle size={17} aria-hidden="true" />
                                            </button>
                                        </div>
                                    ) : null}
                                </div>
                            </aside>

                            {/* 右侧单列曲目列表 */}
                            <div className="detail-split-layout__main custom-scrollbar">
                                {isDailyRecommend && dailyRecommendationError && (
                                    <div className="app-inline-notice mb-4" role="alert">
                                        <span>{t(dailyRecommendationError)}</span>
                                        <button type="button" className="app-section-link" onClick={onRefreshDailyRecommend} disabled={isRefreshingDailyRecommend}>{t("重试")}</button>
                                    </div>
                                )}
                                {isEditing ? (
                                    <div className="track-list track-list--detail relative">
                                        <PlaylistEditableTracks
                                            songs={draftSongs}
                                            dragState={dragState}
                                            onBeginDrag={beginPointerDrag}
                                            onMoveDrag={movePointerDrag}
                                            onFinishDrag={finishPointerDrag}
                                            onMoveSong={moveSong}
                                            onRemoveSong={playlist.kind === 'favorite' ? null : removeSongFromDraft}
                                        />
                                    </div>
                                ) : sortedSongs.length > 0 ? (
                                    <>
                                        {isSelecting && (
                                            <BatchSongBar
                                                songs={sortedSongs}
                                                selectedIds={selectedIds}
                                                onToggleSelectAll={() => setSelectedIds(new Set(sortedSongs.map((s) => String(s.id))))}
                                                onClearSelection={() => setSelectedIds(new Set())}
                                                onExit={() => { setIsSelecting(false); setSelectedIds(new Set()); }}
                                                onAddToPlaylist={onAddToPlaylist}
                                                onDestructiveAction={isPersonalPlaylist ? handleRemoveSongs : undefined}
                                                destructiveLabel={isPersonalPlaylist ? (playlist.kind === 'favorite' ? t("取消收藏") : t("移出歌单")) : undefined}
                                                destructiveBusy={isBatchRemoving}
                                            />
                                        )}
                                        <div className={`track-list track-list--detail transition-opacity duration-300 ${
                                            isRefreshingDailyRecommend ? 'opacity-40 pointer-events-none' : 'opacity-100'
                                        }`}>
                                            {sortedSongs.map((song, index) => (
                                                <TrackRow
                                                    key={song.id}
                                                    song={song}
                                                    songs={sortedSongs}
                                                    index={index}
                                                    variant="detail"
                                                    currentSong={currentSong}
                                                    isPlaying={isPlaying}
                                                    playSong={(selected, list) => {
                                                        recordPlaylistHistory();
                                                        onPlaySong(selected, list, { collectionKey });
                                                    }}
                                                    isLiked={isSongLiked(song)}
                                                    onToggleLiked={showFavoriteAction ? onToggleLiked : null}
                                                    onInsertNext={onInsertNext}
                                                    onAddToPlaylist={onAddToPlaylist}
                                                    onRemove={isPersonalPlaylist && playlist.kind !== 'favorite' ? (target) => handleRemoveSongs([target]) : null}
                                                    removeLabel={t("从此歌单移除")}
                                                    selectable={isSelecting}
                                                    selected={selectedIds.has(String(song.id))}
                                                    onToggleSelect={toggleSelectSong}
                                                />
                                            ))}
                                        </div>
                                        {isLibraryCategory && pagination?.hasMore && (
                                            <div className="py-6 flex justify-center">
                                                <button
                                                    type="button"
                                                    onClick={handleLoadMore}
                                                    disabled={isLoadingMore || isSorting}
                                                    className="inline-flex items-center gap-2 px-6 py-2.5 rounded-full text-xs font-semibold border border-[var(--line)] bg-[var(--surface)] hover:bg-[var(--surface-raised)] text-[var(--ink)] transition-all cursor-pointer disabled:opacity-60"
                                                >
                                                    {isLoadingMore ? (
                                                        <>
                                                            <Loader2 size={14} className="animate-spin text-[var(--accent)]" />
                                                            <span>{t("加载中...")}</span>
                                                        </>
                                                    ) : (
                                                        <span>{t("加载更多")}</span>
                                                    )}
                                                </button>
                                            </div>
                                        )}
                                    </>
                                ) : isPersonalPlaylist ? (
                                    <section className="local-playlist-empty" aria-labelledby="playlist-empty-title">
                                        <span className="local-playlist-empty__mark" aria-hidden="true"><Disc3 size={24} /></span>
                                        <div className="local-playlist-empty__copy">
                                            <h4 id="playlist-empty-title">{t("账号歌单还是空的")}</h4>
                                            <p>{invalidSongCount > 0 ? t("{p0} 首歌曲暂时无法播放。", { p0: (invalidSongCount) }) : t("歌单暂无歌曲")}</p>
                                        </div>
                                        <button type="button" className="primary-button local-playlist-empty__action inline-flex min-h-11 items-center gap-2 px-4 text-sm font-semibold" onClick={assistantAvailable ? onOpenAssistant : onOpenSearch}>
                                            {assistantAvailable && <MessageCircle size={16} aria-hidden="true" />}{assistantAvailable ? t("前往助手挑歌") : t("搜索歌曲")}</button>
                                    </section>
                                ) : (
                                    <section className="state-panel p-8 text-center" aria-labelledby="playlist-empty-title">
                                        <h4 id="playlist-empty-title" className="text-xl">{t("这个歌单还没有可播放的歌曲")}</h4>
                                        <p className="state-panel__copy mt-3">{invalidSongCount > 0 ? t("{p0} 首歌曲缺少可播放资源，歌单仍可编辑。", { p0: (invalidSongCount) }) : t("歌单暂时没有内容。")}</p>
                                    </section>
                                )}
                            </div>
                        </div>
                </div>
            )}
            <PlaylistDescriptionDrawer playlist={playlist} info={playlistInfo} isOpen={isDescriptionOpen} onClose={() => setIsDescriptionOpen(false)} />
        </>
    );
}
