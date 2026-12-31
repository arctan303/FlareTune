import { trackSourceLabel } from '../utils/catalogIdentity.js';
import { artistFromSong, canReferenceAccountSong, isExternalEntity, listHasMixedSources } from '../utils/musicSource.js';
import { formatDuration, isPlayableSong } from '../utils.js';
import { useEffectiveAvailability } from '../services/sourceAvailability.js';
import { formatPlayCount, localizeUnknownArtist, localizeUnknownTitle, t, useLocale } from '../i18n/index.js';
import React, { useEffect, useRef, useState } from 'react';
import { Check, Loader2, MoreVertical } from 'lucide-react';
import LazyImage from './LazyImage';
import SongActionsMenu from './catalog/SongActionsMenu.jsx';
import { HighlightText } from './search/HighlightText.jsx';
import { usePlayerStore } from '../store/usePlayerStore';
import { useShowSourceBadges } from '../store/sourceBadgePreference.js';
import { usePageActivity } from '../hooks/usePageActivity.js';

function unavailableReasonLabel(status) {
    if (status === 'source_disabled') return t('音源已停用');
    if (status === 'auth_expired') return t('音源授权已过期');
    if (status === 'removed') return t('已在来源中移除');
    return t('暂时无法播放');
}

function resolveArtistTargets(song) {
    const artists = Array.isArray(song?.artists)
        ? song.artists.filter((entry) => entry && typeof entry.name === 'string' && entry.name.trim())
        : [];
    if (artists.length > 0) {
        return artists.map((entry, index) => {
            const single = {
                ...song,
                artists: [entry],
                artistId: entry.id || (artists.length === 1 ? song.artistId : null),
            };
            return {
                key: `${index}:${entry.id || entry.name}`,
                name: entry.name,
                artist: artistFromSong(single, entry.name),
            };
        });
    }
    const raw = typeof song?.artist === 'string' ? song.artist.trim() : '';
    if (!raw) return [];
    return [{ key: `0:${raw}`, name: raw, artist: artistFromSong(song, raw) }];
}

const LazyItem = ({ children, height = 80, navIndex }) => {
    const [isVisible, setIsVisible] = useState(false);
    const ref = useRef(null);

    useEffect(() => {
        const element = ref.current;
        if (!element) return undefined;
        const observer = new IntersectionObserver(([entry]) => {
            if (entry.isIntersecting) {
                setIsVisible(true);
                observer.disconnect();
            }
        }, { rootMargin: navIndex !== undefined ? '300px' : '200px' });
        observer.observe(element);
        return () => observer.disconnect();
    }, [navIndex]);

    return <div ref={ref} data-search-nav-index={navIndex} style={{ minHeight: height }}>{isVisible ? children : null}</div>;
};

export function TrackRow({
    song,
    songs,
    index,
    variant = 'featured',
    showPlayCount = true,
    showDuration = true,
    hideAlbum = false,
    leadingRank = null,
    selectable = false,
    selected = false,
    onToggleSelect,
    preferAlbum = false,
    showTrackSource,
    currentSong,
    isPlaying,
    playSong,
    // 'collection' (default): playSong(song, songs) replaces the queue (A1).
    // 'feed': insert right after the current item and play it (A2), without touching isSearchMode.
    playContext = 'collection',
    isLiked,
    onToggleLiked,
    onInsertNext,
    onRemove,
    removeLabel,
    onAddToPlaylist,
    // Search-mode props (merged from SearchTrackRow)
    query,
    isActiveNav = false,
    navIndex,
    liked,
    isPendingLiked: externalPendingLiked,
    isMenuOpen: controlledMenuOpen,
    isBulkSelecting = false,
    isBulkSelected = false,
    showSource,
    onPlay,
    onToggleBulkSelection,
    onToggleMenu,
    onCloseMenu,
    onFilterArtist,
    onOpenArtist,
    onOpenAlbum,
}) {
    useLocale();
    const isSearchMode = onPlay !== undefined || onToggleBulkSelection !== undefined || query !== undefined
        || navIndex !== undefined || onOpenArtist !== undefined || onOpenAlbum !== undefined || onFilterArtist !== undefined;
    const isDetail = variant === 'detail';
    const isCompact = variant === 'compact';
    const active = usePageActivity();
    const availability = useEffectiveAvailability(song);
    const isBuffering = usePlayerStore((state) => state.isBuffering);
    const [internalMenuOpen, setInternalMenuOpen] = useState(false);
    const moreButtonRef = useRef(null);
    const [internalPendingLiked, setInternalPendingLiked] = useState(false);
    const [isExiting, setIsExiting] = useState(false);
    const removeTimerRef = useRef(null);
    const mountedRef = useRef(true);

    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
            if (removeTimerRef.current !== null) {
                clearTimeout(removeTimerRef.current);
                removeTimerRef.current = null;
            }
        };
    }, []);

    useEffect(() => {
        if (!active || selectable) setInternalMenuOpen(false);
    }, [active, selectable]);

    const menuOpen = controlledMenuOpen !== undefined ? controlledMenuOpen : internalMenuOpen;
    const pendingLiked = externalPendingLiked !== undefined ? externalPendingLiked : internalPendingLiked;
    const likedState = isLiked !== undefined ? isLiked : liked;
    const isSelecting = isSearchMode ? (isBulkSelecting && canReferenceAccountSong(song)) : selectable;
    const isSelected = isSearchMode ? isBulkSelected : selected;
    const playable = isSearchMode ? (availability?.status === 'available') : isPlayableSong(song);
    const isCurrent = playable && currentSong?.id === song.id;

    const showSourceBadges = useShowSourceBadges();
    const album = !hideAlbum && typeof song.album === 'string' ? song.album.trim() : '';
    const sourceAllowed = showSource !== undefined
        ? Boolean(showSource)
        : showTrackSource !== undefined
            ? Boolean(showTrackSource) && showSourceBadges
            : !preferAlbum && showSourceBadges && (Array.isArray(songs) ? listHasMixedSources(songs) : true);
    const source = sourceAllowed ? trackSourceLabel(song) : '';
    const featuredContext = [source, preferAlbum && album].filter(Boolean).join(' · ');

    const handleRemove = () => {
        if (isExiting) return;
        setInternalMenuOpen(false);
        setIsExiting(true);
        if (removeTimerRef.current !== null) clearTimeout(removeTimerRef.current);
        removeTimerRef.current = setTimeout(async () => {
            removeTimerRef.current = null;
            try {
                const result = await onRemove?.(song);
                if (result === false && mountedRef.current) setIsExiting(false);
            } catch {
                if (mountedRef.current) setIsExiting(false);
            }
        }, 260);
    };

    const toggleLiked = async (targetSong, event) => {
        if (internalPendingLiked) return;
        setInternalPendingLiked(true);
        try { await onToggleLiked?.(targetSong, event); }
        finally { setInternalPendingLiked(false); }
    };

    const playCollectionSong = (target) => {
        // Pass the exact raw songs index only when verified for this row; parents
        // that pass index from a different list fall back to reference lookup.
        const songIndex = Array.isArray(songs) && Number.isInteger(index) && songs[index] === target
            ? index
            : -1;
        if (songIndex >= 0) playSong?.(target, songs, { queueIndex: songIndex });
        else playSong?.(target, songs);
    };

    const playTrackInContext = (song) => {
        // Feed rows intentionally always use the store's A2 playSingleAsNext so
        // clicking never replaces the queue or toggles search mode.
        if (playContext === 'feed') usePlayerStore.getState?.().playSingleAsNext?.(song);
        else playCollectionSong(song);
    };

    const handleMainClick = (event) => {
        if (isSelecting) {
            if (isSearchMode) onToggleBulkSelection?.(song, event);
            else onToggleSelect?.(song);
            return;
        }
        if (!playable) return;
        if (isSearchMode) onPlay?.(song, songs);
        else if (playContext === 'feed') playTrackInContext(song);
        else playCollectionSong(song);
    };

    const displayTitle = isSearchMode && isExternalEntity(song) && typeof song.displayTitle === 'string' && song.displayTitle.trim()
        ? song.displayTitle
        : localizeUnknownTitle(song.title);
    const artistLabel = isSearchMode ? (song.artist || t('歌手未设置')) : localizeUnknownArtist(song.artist);
    const artistTargets = isSearchMode ? resolveArtistTargets(song) : [];
    const hasDuration = showDuration && Number(song.duration) > 0;
    const unavailableReason = !playable ? unavailableReasonLabel(availability?.status) : '';
    const playAriaLabel = t('播放 {p0} - {p1}', { p0: displayTitle, p1: artistLabel });

    const row = (
        <div
            data-search-nav-index={navIndex}
            title={unavailableReason || undefined}
            style={isExiting ? { maxHeight: 0, opacity: 0, transform: 'translateX(-24px)', overflow: 'hidden', transition: 'all 260ms cubic-bezier(0.16, 1, 0.3, 1)' } : undefined}
            className={`track-row${isCompact ? ' track-row--compact' : ''} group relative flex items-center gap-3 ${playable || isSelecting ? 'cursor-pointer' : 'cursor-default'} ${playable ? '' : 'opacity-55'} ${isCurrent ? 'is-current' : ''} ${isSelected && !isSearchMode ? 'is-selected' : ''} ${menuOpen ? 'is-menu-open z-30' : ''} ${isActiveNav ? 'is-active-nav' : ''}`}
        >
            <button
                type="button"
                className="track-row__main-action"
                onClick={handleMainClick}
                disabled={!playable && !isSelecting}
                aria-pressed={isSelecting ? isSelected : undefined}
                aria-label={isSelecting
                    ? (isSearchMode ? `${isSelected ? t('取消选择') : t('选择')} ${displayTitle}` : t('选择 {p0}', { p0: displayTitle }))
                    : (unavailableReason ? `${playAriaLabel} · ${unavailableReason}` : playAriaLabel)}
            />
            <div className="track-row__state" aria-hidden="true"></div>
            {!isSearchMode && selectable ? (
                <span className={`track-row__checkbox ${selected ? 'is-checked' : ''}`} aria-hidden="true">
                    {selected && <Check size={13} strokeWidth={2.8} />}
                </span>
            ) : leadingRank != null ? (
                <span className="track-row__rank" aria-hidden="true">{leadingRank}</span>
            ) : isDetail && !isSelecting && index != null ? (
                <span className="track-row__number" aria-hidden="true">{String(index + 1).padStart(2, '0')}</span>
            ) : null}
            <div className={`track-row__cover relative ${isDetail || isCompact ? 'h-12 w-12' : 'h-14 w-14'} flex-shrink-0 overflow-hidden${isSearchMode ? ' rounded-lg' : ''}`}>
                <LazyImage
                    src={song.cover_url || '/placeholder-album.svg'}
                    alt={displayTitle ? t('{p0} - {p1} 专辑封面', { p0: displayTitle, p1: artistLabel }) : t('专辑封面')}
                    className="h-full w-full object-cover"
                />
                {!isSearchMode && isCurrent && isBuffering ? (
                    <div className="absolute inset-0 z-[3] flex items-center justify-center bg-black/40 backdrop-blur-[1px]" aria-label={t('正在缓冲')}>
                        <Loader2 size={18} className="animate-spin text-white drop-shadow-sm" />
                    </div>
                ) : isCurrent && isPlaying ? (
                    <div className="playing-bars" aria-label={t('正在播放')}>
                        <div></div><div></div><div></div>
                    </div>
                ) : null}
            </div>
            <div className="flex-1 min-w-0">
                <h4 className="track-row__title truncate text-sm font-semibold">
                    {isSearchMode ? <HighlightText text={displayTitle} query={query} /> : displayTitle}
                </h4>
                {isSearchMode ? (
                    <p className="track-row__meta mt-1 truncate text-xs">
                        {artistTargets.length > 0 ? artistTargets.map((target, idx) => (
                            <span key={target.key}>
                                {idx > 0 ? ' / ' : null}
                                {isSelecting ? (
                                    <span className="relative z-10">
                                        <HighlightText text={target.name} query={query} />
                                    </span>
                                ) : (
                                    <button
                                        type="button"
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            if (onOpenArtist) onOpenArtist(target.artist);
                                            else onFilterArtist?.(target.name);
                                        }}
                                        className="relative z-10 cursor-pointer hover:text-[var(--accent-strong)] hover:underline transition-colors font-normal"
                                        title={t('查看歌手')}
                                    >
                                        <HighlightText text={target.name} query={query} />
                                    </button>
                                )}
                            </span>
                        )) : <span>{artistLabel}</span>}
                        {source && <span> · {source}</span>}
                        {song.album ? (
                            <span>
                                {' · '}
                                {song.albumId && onOpenAlbum && !isSelecting ? (
                                    <button
                                        type="button"
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            onOpenAlbum(song.albumId);
                                        }}
                                        className="relative z-10 cursor-pointer hover:text-[var(--accent-strong)] hover:underline transition-colors font-normal"
                                        title={t('查看专辑')}
                                    >
                                        <HighlightText text={song.album} query={query} />
                                    </button>
                                ) : <span className="relative z-10"><HighlightText text={song.album} query={query} /></span>}
                            </span>
                        ) : null}
                    </p>
                ) : isDetail ? (
                    <div className="track-row__meta flex items-center truncate text-sm">
                        <span className="truncate max-w-[55%]">{artistLabel}</span>
                        {source && <span className="ml-2 shrink-0 text-xs">{source}</span>}
                        {album && (
                            <>
                                <span className="track-row__album-sep mx-2 opacity-50 text-[10px]">•</span>
                                <span className="track-row__album truncate">{album}</span>
                            </>
                        )}
                    </div>
                ) : (
                    <div className="flex items-center gap-1.5 mt-1 truncate">
                        <p className="track-row__meta truncate text-xs">
                            {artistLabel}
                            {featuredContext && ` · ${featuredContext}`}
                        </p>
                    </div>
                )}
            </div>
            <div className={`track-row__actions ${isSearchMode || !isDetail ? 'relative z-10' : ''} flex items-center justify-end gap-2`}>
                {!isSearchMode && showPlayCount && song.play_count != null && song.play_count > 0 ? (
                    <span className="track-row__play-count shrink-0">
                        {formatPlayCount(song.play_count)}
                    </span>
                ) : hasDuration ? (
                    <span className="track-row__duration shrink-0 font-mono text-xs text-[var(--muted)] tabular-nums">
                        {formatDuration(song.duration)}
                    </span>
                ) : null}
                {isSearchMode && isSelecting && (
                    <button
                        type="button"
                        onClick={(event) => onToggleBulkSelection?.(song, event)}
                        aria-pressed={isSelected}
                        aria-label={`${isSelected ? t('取消选择') : t('选择')} ${displayTitle}`}
                        className={`track-row__action rounded-full border ${isSelected ? 'border-[var(--accent)] bg-[var(--accent)] text-white opacity-100' : 'border-[var(--line)]'}`}
                    >
                        {isSelected ? <Check size={16} /> : <span className="h-4 w-4" aria-hidden="true" />}
                    </button>
                )}
                {(isSearchMode || !selectable) && (
                    <div className="relative">
                        <button
                            ref={moreButtonRef}
                            type="button"
                            onClick={(event) => {
                                event.stopPropagation();
                                if (onToggleMenu) onToggleMenu(song.id);
                                else setInternalMenuOpen((prev) => !prev);
                            }}
                            aria-haspopup="menu"
                            aria-expanded={menuOpen}
                            className={`track-row__action ${menuOpen ? 'text-[var(--accent-strong)] !opacity-100' : ''}`}
                            title={t(isSearchMode ? '更多操作' : '歌曲选项')}
                            aria-label={t(isSearchMode ? '更多操作：{p0}' : '歌曲选项：{p0}', { p0: displayTitle })}
                        >
                            <MoreVertical size={17} />
                        </button>
                        {menuOpen && (isSearchMode || active) && (
                            <SongActionsMenu
                                song={song}
                                anchorRef={moreButtonRef}
                                onClose={onCloseMenu || (() => setInternalMenuOpen(false))}
                                isLiked={likedState}
                                isLikePending={pendingLiked}
                                onToggleLiked={onToggleLiked ? (isSearchMode ? onToggleLiked : toggleLiked) : undefined}
                                onPlay={playable && (isSearchMode ? onPlay : (playContext === 'feed' || playSong))
                                    ? (target) => (isSearchMode ? onPlay?.(target) : playTrackInContext(target))
                                    : undefined}
                                onInsertNext={isSearchMode || playable ? onInsertNext : undefined}
                                onAddToPlaylist={onAddToPlaylist}
                                onRemove={!isSearchMode && onRemove ? handleRemove : undefined}
                                removeLabel={removeLabel || t('从歌单删除')}
                            />
                        )}
                    </div>
                )}
            </div>
        </div>
    );

    return <LazyItem height={isCompact ? 56 : 64} navIndex={navIndex}>{row}</LazyItem>;
}

export default TrackRow;
