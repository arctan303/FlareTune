import React, { useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Copy, Disc3, Gauge, Globe, HardDrive, Hash, Pencil, UserRound } from 'lucide-react';
import { localizeUnknownArtist, localizeUnknownTitle, t } from '../../i18n/index.js';
import { showToast, useUIStore } from '../../store/useUIStore.js';
import { artistFromSong, isGroupArtistId, isUnifiedArtistId, parseEntitySource } from '../../utils/musicSource.js';
import { sourceLabel } from '../../utils/catalogIdentity.js';
import { formatPath, syncBrowserHistory } from '../../utils/navigation.js';
import { resolveArtistRouteTarget } from '../../services/catalogRead.js';

const hasStableArtistId = (id) => isUnifiedArtistId(id) || isGroupArtistId(id) || /^yt:artist:/u.test(String(id || ''));

function formatAudioFormat(mime) {
  const value = String(mime || '').toLowerCase();
  if (!value) return '';
  if (value.includes('flac')) return 'FLAC';
  if (value.includes('mpeg') || value.includes('mp3')) return 'MP3';
  if (value.includes('mp4') || value.includes('m4a') || value.includes('aac')) return 'M4A';
  if (value.includes('opus')) return 'OPUS';
  if (value.includes('ogg')) return 'OGG';
  if (value.includes('wav')) return 'WAV';
  return '';
}

function formatDuration(seconds) {
  const value = Number(seconds);
  if (!Number.isFinite(value) || value <= 0) return '';
  const total = Math.floor(value);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

function formatFileSize(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value <= 0) return '';
  if (value >= 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(value / 1024))} KB`;
}

function formatReplayGain(gainDb) {
  if (gainDb == null || gainDb === '') return '';
  const value = Number(gainDb);
  if (!Number.isFinite(value)) return '';
  return `${value > 0 ? '+' : ''}${value.toFixed(1)} dB`;
}

function extractSongArtists(song) {
  const fallbackSource = parseEntitySource(song);
  const rows = Array.isArray(song?.artists) ? song.artists : [];
  const normalized = rows
    .map((item) => {
      const id = hasStableArtistId(item?.id) ? item.id
        : (rows.length === 1 && hasStableArtistId(song?.artistId) ? song.artistId : undefined);
      const isGroup = isGroupArtistId(id);
      return {
        id,
        name: String(item?.name || '').trim(),
        source: isGroup ? null : (item?.source || parseEntitySource(id) || fallbackSource),
      };
    })
    .filter((item) => item.name && item.name !== '未知艺术家');
  if (normalized.length > 0) return normalized;
  const fallback = artistFromSong(song);
  if (fallback?.name && fallback.name !== '未知艺术家') {
    const isGroup = isGroupArtistId(fallback.id);
    return [{ ...fallback, source: isGroup ? null : (fallback.source || fallbackSource) }];
  }
  return [];
}

export default function SongInfoMenuItems({ song, closeMenu, onEditSongInfo = null }) {
  const [selectingArtist, setSelectingArtist] = useState(false);
  const resolvingArtistRef = useRef(false);
  const artists = extractSongArtists(song);
  const songSource = sourceLabel(parseEntitySource(song));
  const audioSpec = [
    formatAudioFormat(song?.mime_type || song?.mimeType),
    formatDuration(song?.duration ?? song?.durationSeconds),
    formatFileSize(song?.file_size ?? song?.fileSize),
  ].filter(Boolean).join(' · ');
  const replayGainText = formatReplayGain(song?.replaygain_track_gain ?? song?.trackGainDb);
  const albumName = song?.album && song.album !== '未知专辑' ? String(song.album).trim() : '';
  const hasId = typeof song?.id === 'string' && /^[A-Za-z0-9_-]{1,256}$/u.test(song.id);
  const artistSummary = artists.length === 1
    ? artists[0].name
    : artists.length === 2
      ? `${artists[0].name} / ${artists[1].name}`
      : artists.length > 2
        ? t('{p0} 等 {p1} 位', { p0: artists[0].name, p1: artists.length })
        : '';

  function navigate(action) {
    closeMenu(false);
    const ui = useUIStore.getState();
    if (ui.isFullScreen) ui.setIsFullScreen(false);
    if (ui.isPlaylistOpen) ui.setIsPlaylistOpen(false);
    action(ui);
  }
  async function openArtist(target) {
    if (resolvingArtistRef.current) return;
    if (hasStableArtistId(target?.id)) {
      navigate(ui => ui.openArtistDrawer(target));
      return;
    }
    resolvingArtistRef.current = true;
    let destination = target;
    try {
      destination = await resolveArtistRouteTarget(target);
    } catch {
      destination = target;
    } finally {
      resolvingArtistRef.current = false;
    }
    navigate(ui => ui.openArtistDrawer(destination));
  }
  async function copy(text, message) {
    const focus = document.activeElement;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const input = document.createElement('textarea');
        input.value = text;
        input.readOnly = true;
        input.style.cssText = 'position:fixed;top:-9999px;left:-9999px;opacity:0;';
        document.body.appendChild(input);
        try {
          input.select();
          if (!document.execCommand('copy')) throw new Error('Clipboard copy unavailable');
        } finally {
          input.remove();
          if (focus?.isConnected) focus.focus({ preventScroll: true });
        }
      }
      showToast(t(message));
    } catch {
      showToast(t('复制失败，请手动复制'));
    }
    closeMenu();
  }

  if (selectingArtist && artists.length > 1) {
    return <>
      <button
        type="button"
        role="menuitem"
        className="track-row__menu-item"
        onClick={(event) => { event.stopPropagation(); setSelectingArtist(false); }}
      >
        <ChevronLeft size={16} aria-hidden="true" />
        <span>{t('选择歌手')}</span>
      </button>
      <div className="my-1 border-t border-[var(--line)]" role="separator" />
      {artists.map((artist, index) => (
        <button
          key={artist.id || `${artist.name}-${index}`}
          type="button"
          role="menuitem"
          className="track-row__menu-item justify-between gap-2"
          onClick={() => { void openArtist(artist); }}
        >
          <span className="flex min-w-0 items-center gap-2">
            <UserRound size={16} className="shrink-0" aria-hidden="true" />
            <span className="truncate">{artist.name}</span>
          </span>
          <ChevronRight size={14} className="shrink-0 text-[var(--muted)]" aria-hidden="true" />
        </button>
      ))}
    </>;
  }

  return <>
    {artists.length > 0 && (
      <button
        type="button"
        role="menuitem"
        className="track-row__menu-item justify-between gap-3"
        onClick={(event) => {
          if (artists.length === 1) {
            void openArtist(artists[0]);
          } else {
            event.stopPropagation();
            setSelectingArtist(true);
          }
        }}
      >
        <span className="flex shrink-0 items-center gap-2">
          <UserRound size={16} aria-hidden="true" />
          <span>{t('歌手')}</span>
        </span>
        <span className="flex min-w-0 items-center gap-1 text-xs text-[var(--muted)]">
          <span className="truncate">{artistSummary}</span>
          <ChevronRight size={14} className="shrink-0" aria-hidden="true" />
        </span>
      </button>
    )}
    {song.albumId ? (
      <button
        type="button"
        role="menuitem"
        className="track-row__menu-item justify-between gap-3"
        onClick={() => navigate(() => syncBrowserHistory(formatPath({ type: 'album', id: song.albumId })))}
      >
        <span className="flex shrink-0 items-center gap-2">
          <Disc3 size={16} aria-hidden="true" />
          <span>{t('专辑')}</span>
        </span>
        <span className="flex min-w-0 items-center gap-1 text-xs text-[var(--muted)]">
          <span className="truncate">{albumName || t('查看专辑')}</span>
          <ChevronRight size={14} className="shrink-0" aria-hidden="true" />
        </span>
      </button>
    ) : albumName ? (
      <div role="menuitem" aria-disabled="true" className="track-row__menu-item cursor-default justify-between gap-3">
        <span className="flex shrink-0 items-center gap-2">
          <Disc3 size={16} aria-hidden="true" />
          <span>{t('专辑')}</span>
        </span>
        <span className="truncate text-xs text-[var(--muted)]">{albumName}</span>
      </div>
    ) : null}
    {songSource && (
      <div role="menuitem" aria-disabled="true" className="track-row__menu-item cursor-default justify-between gap-3">
        <span className="flex shrink-0 items-center gap-2">
          <Globe size={16} aria-hidden="true" />
          <span>{t('歌曲来源')}</span>
        </span>
        <span className="truncate text-xs text-[var(--muted)]">{songSource}</span>
      </div>
    )}
    {audioSpec && (
      <div role="menuitem" aria-disabled="true" className="track-row__menu-item cursor-default justify-between gap-3">
        <span className="flex shrink-0 items-center gap-2">
          <HardDrive size={16} aria-hidden="true" />
          <span>{t('音频')}</span>
        </span>
        <span className="truncate text-xs text-[var(--muted)]">{audioSpec}</span>
      </div>
    )}
    {replayGainText && (
      <div role="menuitem" aria-disabled="true" className="track-row__menu-item cursor-default justify-between gap-3">
        <span className="flex shrink-0 items-center gap-2">
          <Gauge size={16} aria-hidden="true" />
          <span>ReplayGain</span>
        </span>
        <span className="truncate text-xs text-[var(--muted)]">{replayGainText}</span>
      </div>
    )}
    <div className="my-1 border-t border-[var(--line)]" role="separator" />
    <button type="button" role="menuitem" className="track-row__menu-item"
      onClick={() => void copy(`${localizeUnknownTitle(song.title)} - ${localizeUnknownArtist(song.artist)}`, '已复制歌曲信息')}>
      <Copy size={16} aria-hidden="true" /><span>{t('复制歌曲信息')}</span>
    </button>
    {hasId && <button type="button" role="menuitem" className="track-row__menu-item"
      onClick={() => void copy(`id:${song.id}`, '已复制歌曲 ID')}>
      <Hash size={16} aria-hidden="true" /><span>{t('复制歌曲 ID')}</span>
    </button>}
    {onEditSongInfo && <button type="button" role="menuitem" className="track-row__menu-item"
      onClick={(event) => { event.stopPropagation(); closeMenu(false); onEditSongInfo(); }}>
      <Pencil size={16} aria-hidden="true" /><span>{t('编辑歌曲信息')}</span>
    </button>}
  </>;
}
