import { t } from '../i18n/index.js';
import React from 'react';
import {
    ArrowUpDown,
    CheckSquare,
    ChevronRight,
    Disc3,
    ListFilter,
    ListPlus,
    Loader2,
    Pause,
    Pencil,
    Play,
    RefreshCw,
    Save,
    Search,
    Shuffle,
    Trash2,
    X,
} from 'lucide-react';
import usePlaylistEditor from '../hooks/usePlaylistEditor.js';
import { useSourceAvailabilityRevision } from '../services/sourceAvailability.js';
import { listHasMixedSources } from '../utils/musicSource.js';
import { playlistSongView } from '../utils/playlistSongView.js';
import PlaylistEditableTracks from './PlaylistEditableTracks.jsx';
import PageBackButton from './PageBackButton.jsx';
import CollectionDetailPage from './catalog/CollectionDetailPage.jsx';
import PlaylistCover from './PlaylistCover';
import BatchSongBar from './catalog/BatchSongBar.jsx';
import DetailMoreMenu from './catalog/DetailMoreMenu.jsx';
import ActionCircleButton from './catalog/ActionCircleButton.jsx';
import InfiniteSongLoader from './catalog/InfiniteSongLoader.jsx';
import { sourceLabel } from '../utils/catalogIdentity.js';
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
        if (!onLoadMoreLibrarySongs || isLoadingMore || isSorting) return true;
        setIsLoadingMore(true);
        try {
            const result = await onLoadMoreLibrarySongs();
            return result !== false;
        } catch {
            return false;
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
    const [query, setQuery] = React.useState('');
    const [searchOpen, setSearchOpen] = React.useState(false);
    const [sourceFilter, setSourceFilter] = React.useState('');
    const searchInputRef = React.useRef(null);
    const [isSelecting, setIsSelecting] = React.useState(false);
    const [selectedIds, setSelectedIds] = React.useState(() => new Set());
    const [isBatchRemoving, setIsBatchRemoving] = React.useState(false);

    React.useEffect(() => {
        setViewSort('default');
        setSourceFilter('');
        setQuery('');
        setSearchOpen(false);
        setIsSelecting(false);
        setSelectedIds(new Set());
    }, [playlist?.id]);
    React.useEffect(() => {
        if (searchOpen) searchInputRef.current?.focus();
    }, [searchOpen]);

    const sourceAvailabilityRevision = useSourceAvailabilityRevision();
    const { sources, visible: sortedSongs, playable } = React.useMemo(() => playlistSongView(playlistSongs ?? [], {
        source: isPersonalPlaylist ? sourceFilter : '',
        query: isPersonalPlaylist ? query : '',
        sort: viewSort,
    }), [playlistSongs, isPersonalPlaylist, sourceFilter, query, viewSort, sourceAvailabilityRevision]);

    // A narrower view must not silently retain selected tracks outside the result.
    React.useEffect(() => {
        if (!isSelecting) return;
        if (!sortedSongs.length) setIsSelecting(false);
        setSelectedIds(prev => {
            const next = new Set(sortedSongs.map(song => String(song.id)).filter(id => prev.has(id)));
            return next.size === prev.size ? prev : next;
        });
    }, [isSelecting, sortedSongs]);

    const collectionKey = playlist?.id ? `playlist:${playlist.source || ''}:${playlist.id}` : null;
    const activeQueue = usePlayerStore(state => collectionKey && state.playbackCollectionKey === collectionKey
        ? state.playlist : null);
    const isPlaylistActive = React.useMemo(() => {
        if (!activeQueue || !currentSong || activeQueue.length !== playable.length) return false;
        const members = new Set(playable.map(song => song.id));
        return members.has(currentSong.id) && activeQueue.every(song => members.has(song.id));
    }, [activeQueue, currentSong, playable]);
    const isPlaylistPlaying = isPlaylistActive && isPlaying;

    const playbackOptions = {
        collectionKey,
        origin: isPersonalPlaylist && !isDailyRecommend && playlist?.id ? {
            kind: 'playlist', id: String(playlist.id), source: 'member',
            title: playlist.kind === 'favorite' ? t('我的收藏') : playlist.name,
            coverUrl: ambientCoverUrl || playlist.customCoverUrl || '',
        } : undefined,
    };

    const handlePlayAll = () => {
        if (!playable.length) return;
        onPlaySong(playable[0], playable, playbackOptions);
    };

    const handlePrimaryPlay = () => {
        if (isPlaylistActive) {
            usePlayerStore.getState().togglePlay();
            return;
        }
        handlePlayAll();
    };

    const handleShuffle = (event) => {
        if (!playable.length) return;
        playShuffledWithFeedback(playable, event, playbackOptions);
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
            const removedIds = targetSongs.map(song => String(song.id));
            await accountPlaylistsStore.getState().removeSongs(
                playlist.id, removedIds, playlist.revision,
            );
            if (targetSongs.length === 1) {
                const targetSong = targetSongs[0];
                const title = targetSong?.title || t('歌曲');
                const playlistId = playlist.id;
                const songId = removedIds[0];
                showToast(
                    isFav
                        ? t('已取消收藏《{p0}》', { p0: title })
                        : t('已从歌单移出《{p0}》', { p0: title }),
                    5000,
                    {
                        action: {
                            label: '撤销',
                            onAction: async () => {
                                const latestStore = accountPlaylistsStore.getState();
                                const latestRev = latestStore.details?.[playlistId]?.revision
                                    ?? latestStore.playlists?.find((item) => item.id === playlistId)?.revision;
                                if (typeof latestRev !== 'number') {
                                    showToast(t('移出歌曲失败，请稍后重试'));
                                    return;
                                }
                                try {
                                    await latestStore.addSongs(
                                        [{ playlistId, expectedRevision: latestRev }],
                                        [songId],
                                    );
                                    showToast(t('已撤销'));
                                } catch (undoError) {
                                    if (undoError?.status === 409) {
                                        await accountPlaylistsStore.getState().loadDetail(playlistId).catch(() => {});
                                    }
                                    showToast(undoError?.message || t('移出歌曲失败，请稍后重试'));
                                }
                            },
                        },
                    },
                );
            } else {
                showToast(isFav
                    ? t('已取消收藏 {p0} 首歌曲', { p0: targetSongs.length })
                    : t('已从歌单移出 {p0} 首歌曲', { p0: targetSongs.length }));
            }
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
        handleStartEdit,
        handleCancelEdit,
        handleSaveAll,
        handleDeletePlaylist,
        removeSongFromDraft,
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

    const filterSourceList = isPersonalPlaylist && (sources.length > 1 || sourceFilter) ? sources : [];
    const hasSortMenu = playlistSongs.length > 1;
    const hasSourceMenu = filterSourceList.length >= 2 || Boolean(sourceFilter);
    const sourceFilterLabel = (id) => (id === 'local' || id === 'r2') ? t('本地') : sourceLabel(id);
    const activeSortLabel = sortMenuItems.find((item) => item.checked)?.label || '';
    const activeSourceLabel = (!sourceFilter || sourceFilter === 'all') ? t('全部来源') : sourceFilterLabel(sourceFilter);

    const moreMenuItems = [
        playable.length > 0 && { key: 'play', label: isPlaylistPlaying ? t('暂停') : t('播放全部'), icon: isPlaylistPlaying ? Pause : Play, onClick: handlePrimaryPlay },
        playable.length > 0 && { key: 'shuffle', label: t('随机播放'), icon: Shuffle, onClick: handleShuffle },
        sortedSongs.length > 0 && {
            key: 'select',
            label: isSelecting ? t('退出多选') : t('多选'),
            icon: CheckSquare,
            onClick: () => { setIsSelecting((prev) => !prev); setSelectedIds(new Set()); },
        },
        playable.length > 0 && { key: 'enqueue', label: t('加入播放队列'), icon: ListPlus, onClick: (e) => enqueueWithFeedback(playable, e, playbackOptions) },
        isDailyRecommend && onRefreshDailyRecommend && {
            key: 'refresh',
            label: isRefreshingDailyRecommend ? t('刷新中…') : t('换一批'),
            icon: RefreshCw,
            disabled: isRefreshingDailyRecommend || isDailyRecommendCoolingDown,
            onClick: onRefreshDailyRecommend,
        },
        isPersonalPlaylist && playlist?.kind === 'regular' && {
            key: 'edit',
            label: t('编辑歌单'),
            icon: Pencil,
            onClick: () => { setIsSelecting(false); setSelectedIds(new Set()); handleStartEdit(); },
        },
        (hasSortMenu || hasSourceMenu) && { key: 'div-filters', divider: true },
        hasSortMenu && {
            key: 'sort',
            label: t('排序方式'),
            valueLabel: activeSortLabel,
            icon: ArrowUpDown,
            submenuTitle: t('排序方式'),
            submenuItems: sortMenuItems.map((item) => ({ ...item, key: `sort-${item.key}`, role: 'menuitemradio' })),
        },
        hasSourceMenu && {
            key: 'source',
            label: t('按音源筛选'),
            valueLabel: activeSourceLabel,
            icon: ListFilter,
            submenuTitle: t('按音源筛选'),
            submenuItems: [
                { key: 'source-all', label: t('全部来源'), role: 'menuitemradio', checked: !sourceFilter || sourceFilter === 'all', onClick: () => setSourceFilter('') },
                ...filterSourceList.map((src) => {
                    const id = typeof src === 'string' ? src : String(src?.id || '');
                    return { key: `source-${id}`, label: sourceFilterLabel(id), role: 'menuitemradio', checked: sourceFilter === id, onClick: () => setSourceFilter(id) };
                }),
            ],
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
                <CollectionDetailPage
                    className={`playlist-detail w-full ${leaving ? 'playlist-detail-leave' : 'playlist-detail-enter'}`}
                    onBack={onClose}
                    topRight={!isEditing ? (
                        <>
                            {isPersonalPlaylist && playlistSongs.length > 0 && (
                                searchOpen ? (
                                    <div className="search-bar-wrap flex h-10 w-56 sm:w-72 items-center gap-2 rounded-full pl-3.5 pr-1">
                                        <Search size={15} className="shrink-0 text-[var(--muted)]" aria-hidden="true" />
                                        <input
                                            ref={searchInputRef}
                                            type="text"
                                            inputMode="search"
                                            value={query}
                                            onChange={(event) => setQuery(event.target.value)}
                                            onKeyDown={(event) => {
                                                if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
                                                    event.stopPropagation();
                                                    setQuery('');
                                                    setSearchOpen(false);
                                                }
                                            }}
                                            autoComplete="off"
                                            placeholder={t('在歌单中搜索…')}
                                            aria-label={t('在歌单中搜索')}
                                            className="min-w-0 flex-1 bg-transparent text-sm text-[var(--ink)] placeholder:text-[var(--muted)] outline-none"
                                        />
                                        <button
                                            type="button"
                                            onClick={() => { setQuery(''); setSearchOpen(false); }}
                                            aria-label={t('关闭搜索')}
                                            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--muted)] hover:bg-[var(--line)] hover:text-[var(--ink)] cursor-pointer"
                                        >
                                            <X size={15} aria-hidden="true" />
                                        </button>
                                    </div>
                                ) : (
                                    <ActionCircleButton
                                        icon={Search}
                                        iconSize={16}
                                        label={t('在歌单中搜索')}
                                        onClick={() => setSearchOpen(true)}
                                    />
                                )
                            )}
                            <DetailMoreMenu items={moreMenuItems} />
                        </>
                    ) : null}
                    coverClassName="playlist-masthead__cover relative"
                    cover={(
                        <>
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
                        </>
                    )}
                    kind={playlist.kind === 'favorite' ? t("私人精选") : t("歌单")}
                    titleNode={isEditing && playlist.kind !== 'favorite' ? (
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
                    subtitleNode={isEditing && playlist.kind !== 'favorite' ? (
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
                        playlist.kind !== 'favorite' && playlistInfo?.description ? (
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
                        ) : null
                    )}
                    metaNode={(
                        <p className="mt-2 text-xs text-[var(--muted)] tabular-nums">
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
                    )}
                    actions={isEditing ? (
                        <div className="flex flex-wrap items-center justify-center gap-2.5">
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
                                aria-label={t("保存歌单修改")}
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
                    ) : playable.length > 0 ? (
                        <>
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
                        </>
                    ) : null}
                >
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
                                disabled={isSaving}
                                onRemoveSong={removeSongFromDraft}
                            />
                        </div>
                    ) : sortedSongs.length > 0 ? (
                        <>
                            {isSelecting && (
                                <BatchSongBar
                                    playbackOptions={playbackOptions}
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
                                        songs={playable}
                                        showTrackSource={listHasMixedSources(sortedSongs)}
                                        index={index}
                                        variant="detail"
                                        currentSong={currentSong}
                                        isPlaying={isPlaying}
                                        playSong={(selected, list) => onPlaySong(selected, list, playbackOptions)}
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
                            {isLibraryCategory && (
                                <InfiniteSongLoader
                                    enabled={!isEditing && !isSorting}
                                    hasMore={Boolean(pagination?.hasMore)}
                                    loadingMore={isLoadingMore}
                                    onLoadMore={handleLoadMore}
                                    resetKey={`${playlist?.id}:${currentSort}`}
                                />
                            )}
                        </>
                    ) : isPersonalPlaylist && playlistSongs.length > 0 ? (
                        <p className="py-10 text-center text-sm text-[var(--muted)]">{t("未找到匹配的歌曲")}</p>
                    ) : isPersonalPlaylist ? (
                        <section className="local-playlist-empty" aria-labelledby="playlist-empty-title">
                            <span className="local-playlist-empty__mark" aria-hidden="true"><Disc3 size={24} /></span>
                            <div className="local-playlist-empty__copy">
                                <h4 id="playlist-empty-title">{t("账号歌单还是空的")}</h4>
                                <p>{invalidSongCount > 0 ? t("{p0} 首歌曲暂时无法播放。", { p0: (invalidSongCount) }) : t("歌单暂无歌曲")}</p>
                            </div>
                            <button type="button" className="primary-button local-playlist-empty__action inline-flex min-h-11 items-center gap-2 px-4 text-sm font-semibold" onClick={onOpenSearch}>
                                {t("搜索歌曲")}</button>
                        </section>
                    ) : (
                        <section className="state-panel p-8 text-center" aria-labelledby="playlist-empty-title">
                            <h4 id="playlist-empty-title" className="text-xl">{t("这个歌单还没有可播放的歌曲")}</h4>
                            <p className="state-panel__copy mt-3">{invalidSongCount > 0 ? t("{p0} 首歌曲缺少可播放资源，歌单仍可编辑。", { p0: (invalidSongCount) }) : t("歌单暂时没有内容。")}</p>
                        </section>
                    )}
                </CollectionDetailPage>
            )}
            <PlaylistDescriptionDrawer playlist={playlist} info={playlistInfo} isOpen={isDescriptionOpen} onClose={() => setIsDescriptionOpen(false)} />
        </>
    );
}
