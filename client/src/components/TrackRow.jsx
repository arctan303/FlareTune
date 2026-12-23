import { trackSourceLabel } from '../utils/catalogIdentity.js';
import { listHasMixedSources } from '../utils/musicSource.js';
import { formatDuration, isPlayableSong } from '../utils.js';
import { formatPlayCount, localizeUnknownArtist, localizeUnknownTitle, t, useLocale } from '../i18n/index.js';
import React, { useEffect, useRef, useState } from 'react';
import { Check, Loader2, MoreVertical } from 'lucide-react';
import LazyImage from './LazyImage';
import SongActionsMenu from './catalog/SongActionsMenu.jsx';
import { usePlayerStore } from '../store/usePlayerStore';
import { usePageActivity } from '../hooks/usePageActivity.js';

function unavailableReasonLabel(song) {
    const status = song?.availability?.status;
    if (status === 'source_disabled') return t('音源已停用');
    if (status === 'auth_expired') return t('音源授权已过期');
    if (status === 'removed') return t('已在来源中移除');
    return t('暂时无法播放');
}

const LazyItem = ({ children, height = 80 }) => {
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
        }, { rootMargin: '200px' });
        observer.observe(element);
        return () => observer.disconnect();
    }, []);

    return <div ref={ref} style={{ minHeight: height }}>{isVisible ? children : null}</div>;
};

export default function TrackRow({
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
    isLiked,
    onToggleLiked,
    onInsertNext,
    onEnqueue,
    onRemove,
    removeLabel,
    onAddToPlaylist,
}) {
    useLocale();
    const isDetail = variant === 'detail';
    const album = !hideAlbum && typeof song.album === 'string' ? song.album.trim() : '';
    const sourceAllowed = showTrackSource !== undefined
      ? Boolean(showTrackSource)
      : !preferAlbum && (Array.isArray(songs) ? listHasMixedSources(songs) : true);
    const source = sourceAllowed ? trackSourceLabel(song) : '';
    const featuredContext = [source, preferAlbum && album].filter(Boolean).join(' · ');
    const active = usePageActivity();
    const availability = song.availability?.status;
    const playable = isPlayableSong(song) && (!availability || availability === 'available');
    const isCurrent = playable && currentSong?.id === song.id;
    const isBuffering = usePlayerStore((state) => state.isBuffering);
    const [isMoreOpen, setIsMoreOpen] = useState(false);
    const moreButtonRef = useRef(null);
    const [isPendingLiked, setIsPendingLiked] = useState(false);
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
        if (!active || selectable) setIsMoreOpen(false);
    }, [active, selectable]);

    const handleRemove = () => {
        if (isExiting) return;
        setIsMoreOpen(false);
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
        if (isPendingLiked) return;
        setIsPendingLiked(true);
        try { await onToggleLiked?.(targetSong, event); }
        finally { setIsPendingLiked(false); }
    };

    const handleMainClick = () => {
        if (selectable) {
            onToggleSelect?.(song);
            return;
        }
        if (!playable) return;
        playSong?.(song, songs);
    };

    const hasDuration = showDuration && Number(song.duration) > 0;
    const artistLabel = localizeUnknownArtist(song.artist);
    const unavailableText = !playable ? unavailableReasonLabel(song) : '';

    const row = (
        <div
            style={isExiting ? { maxHeight: 0, opacity: 0, transform: 'translateX(-24px)', overflow: 'hidden', transition: 'all 260ms cubic-bezier(0.16, 1, 0.3, 1)' } : undefined}
            className={`track-row group relative flex items-center gap-3.5 ${playable || selectable ? 'cursor-pointer' : 'opacity-55 cursor-default'} ${isCurrent ? 'is-current' : ''} ${selected ? 'is-selected' : ''} ${isMoreOpen ? 'is-menu-open z-30' : ''}`}
        >
            <button
                type="button"
                className="track-row__main-action"
                onClick={handleMainClick}
                disabled={!playable && !selectable}
                aria-pressed={selectable ? selected : undefined}
                aria-label={selectable
                    ? t('选择 {p0}', { p0: localizeUnknownTitle(song.title) })
                    : t('播放 {p0} - {p1}', { p0: localizeUnknownTitle(song.title), p1: artistLabel })}
            />
            <div className="track-row__state" aria-hidden="true"></div>
            {selectable ? (
                <span className={`track-row__checkbox ${selected ? 'is-checked' : ''}`} aria-hidden="true">
                    {selected && <Check size={13} strokeWidth={2.8} />}
                </span>
            ) : leadingRank != null ? (
                <span className="track-row__rank" aria-hidden="true">{leadingRank}</span>
            ) : isDetail ? (
                <span className="track-row__number" aria-hidden="true">{String(index + 1).padStart(2, '0')}</span>
            ) : null}
            <div className={`track-row__cover relative ${isDetail ? 'h-[52px] w-[52px]' : 'h-14 w-14'} flex-shrink-0 overflow-hidden`}>
                <LazyImage
                    src={song.cover_url || '/placeholder-album.svg'}
                    alt={song.title ? t('{p0} - {p1} 专辑封面', { p0: song.title, p1: artistLabel }) : t('专辑封面')}
                    className="h-full w-full object-cover"
                />
                {isCurrent && isBuffering ? (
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
                <h4 className="track-row__title truncate text-sm font-semibold">{localizeUnknownTitle(song.title)}</h4>
                {isDetail ? (
                    <div className="track-row__meta flex items-center truncate text-sm">
                        <span className="truncate max-w-[55%]">{artistLabel}</span>
                        {unavailableText ? (
                            <>
                                <span className="mx-1.5 opacity-60">·</span>
                                <span className="truncate text-xs">{unavailableText}</span>
                            </>
                        ) : (
                            <>
                                {source && <span className="ml-2 shrink-0 text-xs">{source}</span>}
                                {album && (
                                    <>
                                        <span className="mx-2 opacity-50 text-[10px]">•</span>
                                        <span className="track-row__album truncate">{album}</span>
                                    </>
                                )}
                                {showPlayCount && song.play_count != null && song.play_count > 0 && (
                                    <>
                                        <span className="mx-2 opacity-50 text-[10px]">•</span>
                                        <span className="shrink-0 px-1.5 py-0.5 text-[10px] font-mono font-medium rounded-full bg-[color-mix(in_srgb,var(--accent)_12%,var(--surface))] text-[var(--accent)] border border-[color-mix(in_srgb,var(--accent)_20%,transparent)]">
                                            {formatPlayCount(song.play_count)}
                                        </span>
                                    </>
                                )}
                            </>
                        )}
                    </div>
                ) : (
                    <div className="flex items-center gap-1.5 mt-1 truncate">
                        <p className="track-row__meta truncate text-xs">
                            {artistLabel}
                            {(unavailableText || featuredContext) && ` · ${unavailableText || featuredContext}`}
                        </p>
                    </div>
                )}
            </div>
            <div className={`track-row__actions ${isDetail ? '' : 'relative z-10'} flex items-center justify-end gap-2`}>
                {showPlayCount && song.play_count != null && song.play_count > 0 && !isDetail ? (
                    <span className="track-row__duration shrink-0 font-mono text-xs text-[var(--muted)]">
                        {formatPlayCount(song.play_count)}
                    </span>
                ) : hasDuration ? (
                    <span className="track-row__duration shrink-0 font-mono text-xs text-[var(--muted)] tabular-nums">
                        {formatDuration(song.duration)}
                    </span>
                ) : null}
                {!selectable && (
                    <div className="relative">
                        <button
                            ref={moreButtonRef}
                            type="button"
                            onClick={(event) => {
                                event.stopPropagation();
                                setIsMoreOpen((prev) => !prev);
                            }}
                            aria-haspopup="menu"
                            aria-expanded={isMoreOpen}
                            className={`track-row__action opacity-55 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity ${isMoreOpen ? 'text-[var(--accent-strong)] !opacity-100' : ''}`}
                            title={t('歌曲选项')}
                            aria-label={t('歌曲选项：{p0}', { p0: localizeUnknownTitle(song.title) })}
                        >
                            <MoreVertical size={17} />
                        </button>
                        {isMoreOpen && active && (
                            <SongActionsMenu
                                song={song}
                                anchorRef={moreButtonRef}
                                onClose={() => setIsMoreOpen(false)}
                                isLiked={isLiked}
                                isLikePending={isPendingLiked}
                                onToggleLiked={onToggleLiked ? toggleLiked : undefined}
                                onInsertNext={playable ? onInsertNext : undefined}
                                onEnqueue={playable ? onEnqueue : undefined}
                                onAddToPlaylist={onAddToPlaylist}
                                onRemove={onRemove ? handleRemove : undefined}
                                removeLabel={removeLabel || t('从歌单删除')}
                            />
                        )}
                    </div>
                )}
            </div>
        </div>
    );

    return <LazyItem height={isDetail ? 64 : 72}>{row}</LazyItem>;
}
