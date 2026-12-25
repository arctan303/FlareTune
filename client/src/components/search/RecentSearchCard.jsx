import React from 'react';
import { Disc, User, X } from 'lucide-react';
import LazyImage from '../LazyImage';
import { t } from '../../i18n/index.js';
import { parseEntitySource } from '../../utils/musicSource.js';
import { shortSourceLabel } from '../../utils/catalogIdentity.js';

export default function RecentSearchCard({ item, onPlaySong, onOpenArtist, onRemove, showSource = true, editing = false }) {
  const displayAvatar = item.coverUrl;
  const sourceText = showSource ? shortSourceLabel(parseEntitySource(item)) : '';
  const detailText = item.type === 'artist'
    ? [t('歌手'), sourceText].filter(Boolean).join(' · ')
    : [t('歌曲 · {p0}', { p0: (item.artist || t('未知歌手')) }), sourceText].filter(Boolean).join(' · ');

  const handleClick = (e) => {
    if (editing) {
      onRemove?.(item, e);
      return;
    }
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
          handleClick(e);
        }
      }}
      className={`search-recent-card search-tag-chip group relative flex items-center gap-3 p-2.5 rounded-xl bg-[var(--surface)] transition-all cursor-pointer select-none text-left min-w-0${editing ? ' is-editing' : ''}`}
      title={editing ? t("移除此记录") : item.type === 'artist' ? t("进入 {p0} 歌手专区", { p0: (item.name) }) : t("播放 {p0}", { p0: (item.title) })}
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

      <div className={`min-w-0 flex-1 ${editing ? 'pr-6' : 'pr-1 group-hover:pr-6 group-focus-within:pr-6'} transition-[padding] duration-150`}>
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
        className={`search-recent-card__delete search-tag-chip__delete absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 rounded-full text-[var(--muted)] hover:text-[var(--danger)] hover:bg-[var(--line)] transition-all ${editing ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto'}`}
        aria-label={t("删除历史记录 {p0}", { p0: (item.type === 'artist' ? item.name : item.title) })}
        title={t("移除此记录")}
      >
        <X size={14} />
      </button>
    </div>
  );
}
