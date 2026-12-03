import { artistIdentity, isYouTubeEntity, songSourceMetadata } from '../utils/musicSource.js';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { createResilientStorage } from '../utils/browserStorage.js';
import { formatDateTime, formatRelative, t } from '../i18n/index.js';

export const MAX_HISTORY_COUNT = 100;
export const MAX_ARTIST_HISTORY_COUNT = 40;
export const MAX_COLLECTION_HISTORY_COUNT = 40;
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
    audio_url: song.audio_url || '',
    cover_url: song.cover_url || '',
    language: song.language || null,
    playedAt,
    ...songSourceMetadata(song),
    ...(isYouTubeEntity(song) ? {
      source: 'youtube',
      sourceId: song.sourceId || song.source_id || songId.slice(3),
    } : {}),
  };
}

function sameArtistRecord(left, right) {
  if (isYouTubeEntity(left) || isYouTubeEntity(right)) {
    return artistIdentity(left) === artistIdentity(right);
  }
  return artistIdentity(left).trim().toLowerCase() === artistIdentity(right).trim().toLowerCase();
}

function queueSignature(songs = []) {
  return songs.map((item) => String(item?.id || '')).filter(Boolean).join(',');
}

export const usePlayHistoryStore = create(
  persist(
    (set) => ({
      history: [],
      artistHistory: [],
      collectionHistory: [],
      pastQueues: [],
      subject: null,

      setSubject: (accountId) => {
        const subject = accountId ? String(accountId) : null;
        set((state) => state.subject === subject ? state : {
          subject,
          history: [],
          artistHistory: [],
          collectionHistory: [],
          pastQueues: [],
        });
      },

      addSong: (song) => {
        const entry = serializeSongEntry(song);
        if (!entry) return;
        set((state) => {
          const filtered = state.history.filter((s) => String(s.id) !== entry.id);
          return {
            history: [entry, ...filtered].slice(0, MAX_HISTORY_COUNT),
          };
        });
      },

      removeSong: (songId) => {
        if (!songId) return;
        const targetId = String(songId);
        set((state) => ({
          history: state.history.filter((s) => String(s.id) !== targetId),
        }));
      },

      removeSongs: (songIds) => {
        const targets = new Set((songIds || []).map((id) => String(id)));
        if (!targets.size) return;
        set((state) => ({
          history: state.history.filter((s) => !targets.has(String(s.id))),
        }));
      },

      clearHistory: () => {
        set({ history: [] });
      },

      recordArtistVisit: (artist) => {
        const name = String(artist?.name || '').trim();
        if (!name) return;
        const entry = {
          id: artist.id || null,
          name,
          coverUrl: artist.photoUrl || artist.coverUrl || artist.cover_url || '',
          source: artist.source || (isYouTubeEntity(artist) ? 'youtube' : 'local'),
          visitedAt: Date.now(),
        };
        set((state) => ({
          artistHistory: [
            entry,
            ...(state.artistHistory || []).filter((item) => !sameArtistRecord(item, entry)),
          ].slice(0, MAX_ARTIST_HISTORY_COUNT),
        }));
      },

      removeArtist: (artist) => {
        if (!artist) return;
        set((state) => ({
          artistHistory: (state.artistHistory || []).filter((item) => !sameArtistRecord(item, artist)),
        }));
      },

      clearArtistHistory: () => {
        set({ artistHistory: [] });
      },

      recordCollectionPlay: (collection) => {
        const id = String(collection?.id || '').trim();
        const kind = collection?.kind === 'album' ? 'album' : 'playlist';
        if (!id) return;
        const entry = {
          id,
          kind,
          source: collection.source || (kind === 'album' ? 'album' : 'member'),
          title: String(collection.title || collection.name || '').trim() || id,
          subtitle: String(collection.subtitle || collection.artist || '').trim(),
          coverUrl: collection.coverUrl || collection.cover_url || '',
          songCount: Number(collection.songCount) || 0,
          playedAt: Date.now(),
        };
        set((state) => ({
          collectionHistory: [
            entry,
            ...(state.collectionHistory || []).filter((item) => !(item.kind === kind && String(item.id) === id)),
          ].slice(0, MAX_COLLECTION_HISTORY_COUNT),
        }));
      },

      removeCollection: (kind, id) => {
        const targetId = String(id || '');
        set((state) => ({
          collectionHistory: (state.collectionHistory || []).filter((item) => !(item.kind === kind && String(item.id) === targetId)),
        }));
      },

      clearCollectionHistory: () => {
        set({ collectionHistory: [] });
      },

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
      name: 'music-play-history-v2',
      version: 3,
      migrate: (persisted) => ({
        history: Array.isArray(persisted?.history) ? persisted.history : [],
        artistHistory: Array.isArray(persisted?.artistHistory) ? persisted.artistHistory : [],
        collectionHistory: Array.isArray(persisted?.collectionHistory) ? persisted.collectionHistory : [],
        pastQueues: Array.isArray(persisted?.pastQueues) ? persisted.pastQueues : [],
        subject: persisted?.subject ?? null,
      }),
      storage: createJSONStorage(getLocalStorage),
    },
  ),
);
