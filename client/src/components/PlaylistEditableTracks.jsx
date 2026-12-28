import { trackSourceLabel } from '../utils/catalogIdentity.js';
import { listHasMixedSources } from '../utils/musicSource.js';
import { useShowSourceBadges } from '../store/sourceBadgePreference.js';
import { localizeUnknownArtist, t } from '../i18n/index.js';
import React from 'react';
import { Trash2 } from 'lucide-react';
import LazyImage from './LazyImage.jsx';

export default function PlaylistEditableTracks({ songs, onRemoveSong, disabled }) {
    const showSourceBadges = useShowSourceBadges();
    if (songs.length === 0) {
        return (
            <div className="state-panel p-8 text-center border border-dashed border-[var(--line)] rounded-2xl">
                <p className="text-sm text-[var(--muted)]">{t("已移出所有歌曲。点击「保存」将清空歌单，或点击「取消」恢复原状。")}</p>
            </div>
        );
    }

    const showSource = showSourceBadges && listHasMixedSources(songs);
    return songs.map((song, index) => (
        <div key={song.id} className="track-row group relative flex items-center gap-3 sm:gap-4">
            <span className="track-row__number shrink-0 font-mono text-xs text-[var(--faint)]" aria-hidden="true">
                {String(index + 1).padStart(2, '0')}
            </span>
            <div className="track-row__cover relative h-[52px] w-[52px] flex-shrink-0 overflow-hidden rounded-lg">
                <LazyImage
                    src={song.cover_url || '/placeholder-album.svg'}
                    alt={song.title ? t("{p0} - {p1} 专辑封面", { p0: song.title, p1: localizeUnknownArtist(song.artist) }) : t("专辑封面")}
                    className="h-full w-full object-cover"
                />
            </div>
            <div className="flex-1 min-w-0">
                <h4 className="track-row__title truncate text-sm font-semibold text-[var(--ink)]">{song.title}</h4>
                <div className="track-row__meta flex items-center truncate text-xs text-[var(--muted)] mt-0.5">
                    <span className="truncate max-w-[50%]">{song.artist}</span>
                    {showSource && trackSourceLabel(song) && <span className="ml-2 shrink-0">{trackSourceLabel(song)}</span>}
                    {song.album && (
                        <>
                            <span className="mx-1.5 opacity-40 text-[9px]">•</span>
                            <span className="track-row__album truncate">{song.album}</span>
                        </>
                    )}
                </div>
            </div>
            <div className="track-row__actions flex items-center justify-end gap-1">
                <button
                    type="button"
                    disabled={disabled}
                    onClick={() => onRemoveSong(song.id)}
                    className="track-row__action text-[var(--danger)] hover:opacity-80"
                    title={t("从歌单移除")}
                    aria-label={t("从歌单移除 {p0}", { p0: (song.title) })}
                >
                    <Trash2 size={18} />
                </button>
            </div>
        </div>
    ));
}
