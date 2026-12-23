import React, { useEffect, useState } from 'react';
import { Disc, User, X } from 'lucide-react';
import LazyImage from '../LazyImage';
import { t } from '../../i18n/index.js';
import { isExternalEntity, parseEntitySource } from '../../utils/musicSource.js';
import { shortSourceLabel } from '../../utils/catalogIdentity.js';
import { authenticatedFetch } from '../../services/authenticatedFetch.js';
import {
  getArtistPhotoApiBase,
  ARTIST_PHOTO_CACHE,
  preloadAndDecodeImage,
} from '../../hooks/useArtistPhotos.js';

export default function RecentSearchCard({ item, onPlaySong, onOpenArtist, onRemove, showSource = true }) {
  const [photoUrl, setPhotoUrl] = useState(null);

  useEffect(() => {
    if (item.type !== 'artist' || !item.name || isExternalEntity(item)) return;
    const trimmed = item.name.trim();
    if (ARTIST_PHOTO_CACHE.has(trimmed)) {
      const cached = ARTIST_PHOTO_CACHE.get(trimmed);
      if (Array.isArray(cached) && cached.length > 0 && cached[0]?.url) {
        setPhotoUrl(cached[0].url);
        return;
      }
    }
    let cancelled = false;
    const apiBase = getArtistPhotoApiBase();
    authenticatedFetch(`${apiBase}/api/artist-photo?name=${encodeURIComponent(trimmed)}`, { credentials: 'include' })
      .then((r) => r.json())
      .then((data) => {
        if (cancelled) return;
        const photos = data?.data?.photos || [];
        ARTIST_PHOTO_CACHE.set(trimmed, photos);
        if (photos.length > 0 && photos[0]?.url) {
          setPhotoUrl(photos[0].url);
          preloadAndDecodeImage(photos[0].url);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [item.type, item.name]);

  const displayAvatar = photoUrl || item.coverUrl;
  const sourceText = showSource ? shortSourceLabel(parseEntitySource(item)) : '';
  const detailText = item.type === 'artist'
    ? [t('歌手'), sourceText].filter(Boolean).join(' · ')
    : [t('歌曲 · {p0}', { p0: (item.artist || t('未知歌手')) }), sourceText].filter(Boolean).join(' · ');

  const handleClick = () => {
    if (item.type === 'artist') {
      onOpenArtist?.({
        ...item,
        name: item.name,
        coverUrl: displayAvatar,
      });
    } else if (item.type === 'song') {
      onPlaySong?.(item.song || item);
    }
  };

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={handleClick}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          handleClick();
        }
      }}
      className="search-recent-card search-tag-chip group relative flex items-center gap-3 p-2.5 rounded-xl bg-[var(--surface)] transition-all cursor-pointer select-none text-left min-w-0"
      title={item.type === 'artist' ? t("进入 {p0} 歌手专区", { p0: (item.name) }) : t("播放 {p0}", { p0: (item.title) })}
    >
      <div className="relative shrink-0 flex items-center justify-center">
        {item.type === 'artist' ? (
          <div className="w-12 h-12 rounded-full overflow-hidden bg-neutral-800 shadow-xs flex items-center justify-center transition-transform group-hover:scale-105">
            {displayAvatar ? (
              <LazyImage src={displayAvatar} alt="" className="w-full h-full object-cover" />
            ) : (
              <User size={20} className="text-[var(--muted)]" />
            )}
          </div>
        ) : (
          <div className="w-12 h-12 rounded-lg overflow-hidden bg-neutral-800 shadow-xs flex items-center justify-center transition-transform group-hover:scale-105">
            {item.coverUrl ? (
              <LazyImage src={item.coverUrl} alt="" className="w-full h-full object-cover" />
            ) : (
              <Disc size={20} className="text-[var(--muted)]" />
            )}
          </div>
        )}
      </div>

      <div className="min-w-0 flex-1 pr-6">
        <h4 className="text-sm font-semibold text-[var(--ink)] truncate group-hover:text-[var(--accent)] transition-colors">
          {item.type === 'artist' ? item.name : item.title}
        </h4>
        <p className="text-xs text-[var(--muted)] truncate mt-0.5">
          {detailText}
        </p>
      </div>

      <button
        type="button"
        onClick={(e) => onRemove(item, e)}
        className="search-recent-card__delete search-tag-chip__delete absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 rounded-full text-[var(--muted)] hover:text-[var(--danger)] hover:bg-[var(--line)] transition-all opacity-70 group-hover:opacity-100"
        aria-label={t("删除历史记录 {p0}", { p0: (item.type === 'artist' ? item.name : item.title) })}
        title={t("移除此记录")}
      >
        <X size={14} />
      </button>
    </div>
  );
}
