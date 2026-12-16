import { trackSourceLabel } from '../../utils/catalogIdentity.js';
import { isYouTubeEntity, canReferenceAccountSong } from '../../utils/musicSource.js';
import { formatDuration } from '../../utils.js';
import { t } from '../../i18n/index.js';
import React, { useRef, useState, useEffect } from 'react';
import { MoreVertical, Check } from 'lucide-react';
import LazyImage from '../LazyImage';
import SongActionsMenu from '../catalog/SongActionsMenu.jsx';
import { HighlightText } from './HighlightText';
import { getLanguageShortLabel } from '../../constants/language';
import { resolveSongLanguage } from '../../utils/songType';

const LazyItem = ({ children, height = 72, navIndex }) => {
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
    }, { rootMargin: '300px' });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return <div ref={ref} data-search-nav-index={navIndex} style={{ minHeight: height }}>{isVisible ? children : null}</div>;
};

export function SearchTrackRow({
  song,
  songs,
  query,
  currentSong,
  isPlaying,
  isActiveNav,
  navIndex,
  liked,
  isPendingLiked,
  isPopAnimating,
  isMenuOpen,
  isBulkSelecting,
  isBulkSelected,
  onPlay,
  onToggleLiked,
  onAnimationEnd,
  onAddToPlaylist,
  onToggleBulkSelection,
  onInsertNext,
  onToggleMenu,
  onCloseMenu,
  onFilterArtist,
}) {
  const selecting = isBulkSelecting && canReferenceAccountSong(song);
  const isCurrent = currentSong?.id === song.id;
  const songLang = resolveSongLanguage(song);
  const source = trackSourceLabel(song);
  const artistLabel = song.artist || t('歌手未设置');
  const displayTitle = isYouTubeEntity(song) && typeof song.displayTitle === 'string' && song.displayTitle.trim()
    ? song.displayTitle : song.title;
  const moreButtonRef = useRef(null);

  return (
    <LazyItem height={72} navIndex={navIndex}>
      <div
        data-search-nav-index={navIndex}
        className={`track-row group relative flex cursor-pointer items-center gap-4 ${isCurrent ? 'is-current' : ''} ${isMenuOpen ? 'is-menu-open z-30' : ''} ${isActiveNav ? 'is-active-nav' : ''}`}
      >
        <button
          type="button"
          className="track-row__main-action"
          onClick={(event) => (selecting ? onToggleBulkSelection(song, event) : onPlay(song, songs))}
          aria-label={selecting
            ? `${isBulkSelected ? t("取消选择") : t("选择")} ${displayTitle}`
            : t("播放 {p0} - {p1}", { p0: displayTitle, p1: artistLabel })}
        />
        <div className="track-row__state" aria-hidden="true"></div>
        <div className="track-row__cover relative h-14 w-14 flex-shrink-0 overflow-hidden rounded-lg">
          <LazyImage
            src={song.cover_url || '/placeholder-album.svg'}
            className="h-full w-full object-cover"
            alt={displayTitle ? t("{p0} - {p1} 专辑封面", { p0: displayTitle, p1: artistLabel }) : t("专辑封面")}
          />
          {isCurrent && isPlaying ? (
            <div className="playing-bars" aria-label={t("正在播放")}>
              <div></div><div></div><div></div>
            </div>
          ) : null}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 min-w-0">
            <h4 className="track-row__title truncate text-sm font-semibold">
              <HighlightText text={displayTitle} query={query} />
            </h4>
            {(() => {
              if (isYouTubeEntity(song) && !song.language) return null;
              const label = getLanguageShortLabel(songLang);
              let badgeClass = 'search-type-badge search-type-badge--other';
              if (songLang === 'zh') badgeClass = 'search-type-badge search-type-badge--native';
              else if (songLang === 'instrumental') badgeClass = 'search-type-badge search-type-badge--pure';
              else if (songLang === 'en') badgeClass = 'search-type-badge search-type-badge--en';
              else if (songLang === 'ja') badgeClass = 'search-type-badge search-type-badge--ja';
              else if (songLang === 'ko') badgeClass = 'search-type-badge search-type-badge--ko';
              else if (songLang) badgeClass = 'search-type-badge search-type-badge--foreign';

              return (
                <span className={badgeClass}>
                  {label}
                </span>
              );
            })()}
          </div>
          <p className="track-row__meta mt-1 truncate text-xs">
            {song.artist ? <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onFilterArtist(song.artist);
              }}
              className="hover:text-[var(--accent-strong)] hover:underline transition-colors font-normal"
              title={t("按歌手 {p0} 筛选", { p0: song.artist })}
            >
              <HighlightText text={song.artist} query={query} />
            </button> : <span>{artistLabel}</span>}
            {source && <span> · {source}</span>}
            {song.album ? (
              <span>
                {' · '}
                <HighlightText text={song.album} query={query} />
              </span>
            ) : null}
          </p>
        </div>
        <div className="track-row__actions relative z-10 flex items-center justify-end gap-2">
          {Number(song.duration) > 0 && (
            <span className="track-row__duration shrink-0 font-mono text-xs text-[var(--muted)] tabular-nums">
              {formatDuration(song.duration)}
            </span>
          )}
          {selecting && (
            <button
              type="button"
              onClick={(event) => onToggleBulkSelection(song, event)}
              aria-pressed={isBulkSelected}
              aria-label={`${isBulkSelected ? t("取消选择") : t("选择")} ${displayTitle}`}
              className={`track-row__action rounded-full border ${isBulkSelected ? 'border-[var(--accent)] bg-[var(--accent)] text-white opacity-100' : 'border-[var(--line)]'}`}
            >
              {isBulkSelected ? <Check size={16} /> : <span className="h-4 w-4" aria-hidden="true" />}
            </button>
          )}
          <div className="relative">
            <button
              ref={moreButtonRef}
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                onToggleMenu(song.id);
              }}
              className={`track-row__action ${isMenuOpen ? 'text-[var(--accent-strong)] opacity-100' : ''}`}
              title={t("更多操作")}
              aria-label={t("更多操作：{p0}", { p0: displayTitle })}
              aria-haspopup="menu"
              aria-expanded={isMenuOpen}
            >
              <MoreVertical size={17} />
            </button>
            {isMenuOpen && (
              <SongActionsMenu song={song} anchorRef={moreButtonRef} onClose={onCloseMenu}
                isLiked={liked} isLikePending={isPendingLiked} onToggleLiked={onToggleLiked}
                onInsertNext={onInsertNext} onAddToPlaylist={onAddToPlaylist} />
            )}
          </div>
        </div>
      </div>
    </LazyItem>
  );
}

export default SearchTrackRow;
