import { isExternalEntity, parseEntitySource, songSourceMetadata } from '../utils/musicSource.js';
import { getApiBaseUrl } from '../services/apiBase.js';
import { createAccountHistory } from './accountHistory.js';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { createResilientStorage } from '../utils/browserStorage.js';
import { formatDateTime, formatRelative, t } from '../i18n/index.js';
import { stripAudioQuality } from '../../../shared/audioQuality.js';

export { MAX_HISTORY_COUNT, MAX_ARTIST_HISTORY_COUNT, MAX_COLLECTION_HISTORY_COUNT } from './accountHistory.js';
export const MAX_PAST_QUEUES_COUNT = 20;

const historyStorage = createResilientStorage();
const getLocalStorage = () => historyStorage;

export function formatRelativeTime(timestamp) {
  if (!timestamp || !Number.isFinite(timestamp)) return '';
  const now = Date.now();
  const diffSec = Math.max(0, Math.floor((now - timestamp) / 1000));
  if (diffSec < 60) return t('刚刚');
  if (diffSec < 3600) return formatRelative(-Math.floor(diffSec / 60), 'minute');
  if (diffSec < 86400) return formatRelative(-Math.floor(diffSec / 3600), 'hour');
  if (diffSec < 604800) return formatRelative(-Math.floor(diffSec / 86400), 'day');
  return formatDateTime(new Date(timestamp), { month: 'short', day: 'numeric' });
}

function serializeSongEntry(song, playedAt = Date.now()) {
  if (!song || !song.id) return null;
  const songId = String(song.id).trim();
  if (!songId) return null;
  return {
    id: songId,
    title: song.title || '未知曲目',
    artist: song.artist || '未知艺术家',
    album: song.album || '',
    duration: Number(song.duration) || 0,
    audio_url: stripAudioQuality(song.audio_url || ''),
    cover_url: song.cover_url || '',
    language: song.language || null,
    playedAt,
    ...songSourceMetadata(song),
    ...(isExternalEntity(song) ? {
      source: parseEntitySource(song),
      ...((song.sourceId || song.source_id || (songId.startsWith('yt:') ? songId.slice(3) : ''))
        ? { sourceId: song.sourceId || song.source_id || songId.slice(3) }
        : {}),
    } : {}),
  };
}


function queueSignature(songs = []) {
  return songs.map((item) => String(item?.id || '')).filter(Boolean).join(',');
}

export const usePlayHistoryStore = create(
  persist(
    (set, get) => ({
      ...createAccountHistory(set, get),
      pastQueues: [],

      recordPastQueue: ({ songs = [], currentSong = null, label = '' } = {}) => {
        const serialized = (Array.isArray(songs) ? songs : [])
          .map((song) => serializeSongEntry(song, Date.now()))
          .filter(Boolean)
          .slice(0, 100);
        if (!serialized.length) return;
        const sig = queueSignature(serialized);
        const now = Date.now();
        const entry = {
          id: `q-${now}-${Math.random().toString(36).slice(2, 7)}`,
          signature: sig,
          label: String(label || '').trim(),
          savedAt: now,
          currentSongId: currentSong?.id ? String(currentSong.id) : serialized[0].id,
          currentSongTitle: currentSong?.title || serialized[0].title,
          songs: serialized,
        };
        set((state) => {
          const filtered = (state.pastQueues || []).filter((item) => item.signature !== sig);
          return {
            pastQueues: [entry, ...filtered].slice(0, MAX_PAST_QUEUES_COUNT),
          };
        });
      },

      removePastQueue: (id) => {
        if (!id) return;
        set((state) => ({
          pastQueues: (state.pastQueues || []).filter((item) => item.id !== id),
        }));
      },

      clearPastQueues: () => {
        set({ pastQueues: [] });
      },
    }),
    {
      name: 'music-play-history-v2' + (getApiBaseUrl() ? ':' + encodeURIComponent(getApiBaseUrl()) : ''),
      version: 4,
      // Older records came from visits and immediate play clicks. Only the
      // queue snapshots have equivalent semantics after this upgrade.
      migrate: persisted => ({
        pastQueues: Array.isArray(persisted?.pastQueues) ? persisted.pastQueues : [],
        subject: persisted?.subject ?? null,
      }),
      partialize: ({ subject, base, pastQueues }) => ({ subject, base, pastQueues }),
      storage: createJSONStorage(getLocalStorage),
    },
  ),
);
