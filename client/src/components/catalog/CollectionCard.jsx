import { shortSourceLabel } from '../../utils/catalogIdentity.js';
import { useShowSourceBadges } from '../../store/sourceBadgePreference.js';
import { t } from '../../i18n/index.js';
import React from 'react';
import { User } from 'lucide-react';
import LazyImage from '../LazyImage.jsx';
import PlaylistCover from '../PlaylistCover.jsx';
import { resolveCoverUrl } from '../../utils.js';

export default function CollectionCard({ kind, item, songsMap, onOpen, onPrefetch, isOpening = false, showSource = true, alwaysShowSource = false }) {
  const showSourceBadges = useShowSourceBadges();
  const isPlaylist = kind === 'playlist';
  const allowSource = Boolean(showSource) && (alwaysShowSource || showSourceBadges);
  const { title, meta, label } = collectionCardCopy(kind, item);
  return (
    <button type="button" className={`record-card collection-card group cursor-pointer ${isOpening ? 'is-opening' : ''}`}
      onClick={(event) => onOpen?.(item, event)}
      onPointerEnter={(event) => { if (event.pointerType === 'mouse') onPrefetch?.(item); }}
      onPointerDown={() => onPrefetch?.(item)} onFocus={() => onPrefetch?.(item)}
      data-playlist-id={isPlaylist ? item.id : undefined}
      aria-busy={isOpening} aria-label={t("打开{p0} {p1}", { p0: label, p1: title })}>
      <div className="record-card__cover mb-3 overflow-hidden rounded-xl">
        <CollectionCardCover kind={kind} item={item} songsMap={songsMap} />
      </div>
      <h3 className="record-card__title truncate text-sm font-semibold">{title}</h3>
      <p className="record-card__meta mt-1 truncate text-xs">{[allowSource && !isPlaylist && shortSourceLabel(item.source), meta].filter(Boolean).join(' · ')}</p>
      {isOpening && <span className="record-card__opening" role="status">{t("正在打开")}</span>}
    </button>
  );
}

export function collectionCardCopy(kind, item) {
  if (kind === 'playlist') return {
    title: item.kind === 'favorite' ? t('我的收藏') : item.name,
    meta: t('{p0} 首', { p0: item.songCount || 0 }), label: t('歌单'),
  };
  if (kind === 'artist') return { title: item.title, meta: t('歌手'), label: t('歌手') };
  return { title: item.title, meta: item.artist || '', label: t('专辑') };
}

export function CollectionCardCover({ kind, item, songsMap }) {
  if (kind === 'playlist') return <PlaylistCover playlist={item} songsMap={songsMap} />;
  const artist = kind === 'artist';
  return <div className={`aspect-square overflow-hidden bg-[var(--surface-raised)] ${artist ? 'rounded-full' : 'rounded-xl'}`}>
    {artist && !item.coverUrl ? <div className="flex h-full items-center justify-center">
      <User size={36} aria-hidden="true" className="text-[var(--muted)]" />
    </div> : <LazyImage src={resolveCoverUrl(item.coverUrl)} fallback="/placeholder-album.svg"
      alt={artist ? item.title : t('{p0} 专辑封面', { p0: item.title })} className="h-full w-full object-cover" />}
  </div>;
}
