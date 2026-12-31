import { createListeningSession } from './listeningSession.js';
import { t } from '../i18n/index.js';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { useUIStore, showToast } from './useUIStore.js';
import { hasStreamReference, isPlayableSong } from '../utils.js';
import { planInsertNext, planQueueEdit, reorderQueue, resolvePlayableTargetIndex, resolveQueueIndex, sanitizePlayableQueue } from './playerQueue.js';
import { usePlayHistoryStore } from './usePlayHistoryStore.js';
import { isPlaybackMode, PLAYBACK_MODE_NAMES, PLAYBACK_MODES } from '../constants/playbackModes.js';
import { throttledLocalStorage } from './throttledStorage.js';
import { createPlayerPersistenceStorage } from './playerPersistence.js';
import { isExternalEntity } from '../utils/musicSource.js';
import { readStoredAudioQuality, stripAudioQuality, withAudioQuality } from '../../../shared/audioQuality.js';

const withPlaybackQuality = (song) => {
  if (!song || typeof song !== 'object' || typeof song.audio_url !== 'string' || !song.audio_url) return song;
  if (!isExternalEntity(song)) return song;
  const audioUrl = withAudioQuality(song.audio_url, readStoredAudioQuality());
  return audioUrl === song.audio_url ? song : { ...song, audio_url: audioUrl };
};

const cleanSongAudioUrlCache = new WeakMap();
const cleanSongAudioUrl = (song) => {
  if (!song || typeof song !== 'object' || typeof song.audio_url !== 'string') return song;
  const cached = cleanSongAudioUrlCache.get(song);
  if (cached !== undefined) return cached;
  const audioUrl = stripAudioQuality(song.audio_url);
  const cleaned = audioUrl === song.audio_url ? song : { ...song, audio_url: audioUrl };
  cleanSongAudioUrlCache.set(song, cleaned);
  return cleaned;
};

const isCleanExternalSong = (song) => isExternalEntity(song)
  && typeof song?.audio_url === 'string'
  && Boolean(song.audio_url)
  && stripAudioQuality(song.audio_url) === song.audio_url;

// Keep the original queue reference when nothing needs cleaning so the
// persistence layer can deduplicate progress-only updates by identity.
const cleanPlaylistAudioUrlsCache = new WeakMap();
const cleanPlaylistAudioUrls = (playlist) => {
  if (!Array.isArray(playlist)) return playlist;
  const cached = cleanPlaylistAudioUrlsCache.get(playlist);
  if (cached !== undefined) return cached;
  let changed = false;
  const cleaned = playlist.map((song) => {
    const next = cleanSongAudioUrl(song);
    if (next !== song) changed = true;
    return next;
  });
  const result = changed ? cleaned : playlist;
  cleanPlaylistAudioUrlsCache.set(playlist, result);
  return result;
};

export const usePlayerStore = create(
  persist(
    (set, get) => {
      // 通用 setter 工厂：支持直接值或函数式更新
      const makeSetter = (key) => (val) =>
        set({ [key]: typeof val === 'function' ? val(get()[key]) : val });

      const listeningSession = createListeningSession();

      const resolveCurrentIndex = () => resolveQueueIndex(get().playlist, get().currentSong, get().currentIndex);

      // 歌曲切换只更新状态，由 React 的 <audio src={...}> 负责加载。
      // Store 再写一次 audio.src 会与 React 提交产生竞态并中断首次 play()。
      const selectSongForPlayback = (song, extraState = {}, options = {}) => {
          if (!isPlayableSong(song)) return false;
          const playbackSong = withPlaybackQuality(song);
          const { currentSong, audioRef, playlist: curPlaylist, currentIndex: curIndex } = get();
          const effectivePlaylist = extraState.playlist || curPlaylist;
          const requestedIndex = Number.isInteger(extraState.currentIndex)
              ? extraState.currentIndex
              : (effectivePlaylist === curPlaylist ? curIndex : -1);
          let nextIndex = -1;
          if (Number.isInteger(requestedIndex)
              && requestedIndex >= 0
              && requestedIndex < effectivePlaylist.length
              && effectivePlaylist[requestedIndex]?.id === playbackSong.id) {
              nextIndex = requestedIndex;
          } else {
              const byReference = effectivePlaylist.indexOf(song);
              nextIndex = byReference >= 0
                  ? byReference
                  : effectivePlaylist.findIndex(s => s.id === playbackSong.id);
          }

          if (!options.forceReload || currentSong?.id !== playbackSong.id) listeningSession.begin(playbackSong, options);
          const isSameResource = currentSong?.id === playbackSong.id
              && currentSong?.audio_url === playbackSong.audio_url;
          const reusesCurrentUrl = currentSong?.audio_url
              && currentSong.audio_url === playbackSong.audio_url;
          const forceReload = options.forceReload || Boolean(audioRef?.current?.error);
          const lyricsResetState = currentSong?.id === song.id
              ? {}
              : {
                  lyrics: [],
                  lyricsStatus: 'loading',
                  currentLyricIndex: 0,
                  translationAvailable: false,
                  translationSupported: false,
                  lyricsResultRef: null,
                  lyricSourceId: null,
                  translationError: null,
                  translationState: 'unavailable',
                  translationStartedAt: null,
                  resolvedLyricSource: null,
                  lyricFormat: 'none',
                  lyricSyncMode: 'none',
                  lyricOffsetMs: 0,
                  lyricInterludes: [],
              };

          let computedDirection = extraState.switchDirection;
          if (!computedDirection) {
              const oldIdx = resolveQueueIndex(curPlaylist, currentSong, curIndex);
              const newIdx = nextIndex;
              computedDirection = (oldIdx >= 0 && newIdx >= 0 && newIdx < oldIdx) ? 'prev' : 'next';
          }

          set({
              switchDirection: computedDirection || 'next',
              ...extraState,
              ...lyricsResetState,
              currentIndex: nextIndex,
              currentSong: playbackSong,
              playbackOwnershipGeneration: get().playbackOwnershipGeneration + 1,
              isPlaying: true,
              shouldAutoPlay: forceReload || !isSameResource,
          });

          if (audioRef?.current && reusesCurrentUrl) {
              audioRef.current.currentTime = 0;
          }

          if (forceReload && isSameResource && audioRef?.current) {
              audioRef.current.load();
          } else if (isSameResource && audioRef?.current) {
              get().tryPlay();
          }
          return true;
      };

      let playbackAttempt = 0, cancelledAttempt = 0;
      const revokePendingPlayback = () => { cancelledAttempt = ++playbackAttempt; };
      const contextOwner = () => {
          const session = useUIStore.getState().authSession;
          return session?.authenticated ? JSON.stringify([session.user?.accountId, session.user?.role]) : '';
      };

      return {
      // Runtime-only ownership. A restored/new playback may reuse the same
      // cached song and audio URL; stale async callbacks must distinguish it.
      playbackOwnershipGeneration: 0,
      listeningSession,
      playbackCollectionKey: null,
      queueContextReady: false,
      queueContextOwner: null,
      setQueueContextReady: value => {
          const ready = value === true;
          const owner = ready ? contextOwner() : null;
          if (!ready || get().queueContextOwner !== owner) listeningSession.reset();
          set({ queueContextReady: ready, queueContextOwner: owner,
              ...(!ready || get().queueContextOwner !== owner ? { playbackCollectionKey: null } : {}),
              ...(ready && (!get().queueContextReady || get().queueContextOwner !== owner)
                  ? { playbackOwnershipGeneration: get().playbackOwnershipGeneration + 1 } : {}) });
      },
      currentSong: null,
      currentIndex: -1,
      switchDirection: 'next',
      setCurrentSong: (song) => {
          if (song && !isPlayableSong(song)) return false;
          const prev = get().currentSong;
          const nextIndex = song ? resolveQueueIndex(get().playlist, song, -1) : -1;
          if (song && (!prev || prev.id !== song.id)) {
              set({
                  currentSong: song,
                  currentIndex: nextIndex,
                  isLyricsLoading: true,
                  translationAvailable: false,
                  translationSupported: false,
                  lyricsResultRef: null,
                  lyricSourceId: null,
                  translationError: null,
                  translationState: 'unavailable',
                  translationStartedAt: null,
                  resolvedLyricSource: null,
                  lyricFormat: 'none',
                  lyricSyncMode: 'none',
                  lyricOffsetMs: 0,
                  lyricInterludes: [],
              });
          } else {
              set({ currentSong: song, currentIndex: nextIndex });
          }
          return true;
      },
      patchSongMetadata: (songId, patch) => {
          if (!songId || !patch) return;
          const { currentSong, playlist } = get();
          const patchItem = (s) => (s && s.id === songId ? { ...s, ...patch } : s);
          set({
              currentSong: patchItem(currentSong),
              playlist: Array.isArray(playlist) ? playlist.map(patchItem) : playlist,
          });
      },

      playlist: [],
      setPlaylist: (value, { affectedSongIds } = {}) => {
          const nextPlaylist = sanitizePlayableQueue(typeof value === 'function' ? value(get().playlist) : value);
          const nextCurrentIndex = resolveQueueIndex(nextPlaylist, get().currentSong, resolveCurrentIndex());
          if (affectedSongIds) {
              for (const id of affectedSongIds) {
                  if (!nextPlaylist.some((item) => String(item?.id) === String(id))) {
                      listeningSession.detach({ id });
                  }
              }
          } else listeningSession.clearQueue();
          set({ playlist: nextPlaylist, currentIndex: nextCurrentIndex, playbackCollectionKey: null });
      },
      reorderPlaylist: (fromIndex, toIndex) => {
          const { playlist } = get();
          const nextPlaylist = reorderQueue(playlist, fromIndex, toIndex);
          if (nextPlaylist === playlist) return false;
          const boundedTo = Math.max(0, Math.min(nextPlaylist.length - 1, toIndex));
          const currentIdx = resolveCurrentIndex();
          let nextCurrentIndex = currentIdx;
          if (currentIdx >= 0) {
              if (fromIndex === currentIdx) nextCurrentIndex = boundedTo;
              else if (fromIndex < currentIdx && boundedTo >= currentIdx) nextCurrentIndex = currentIdx - 1;
              else if (fromIndex > currentIdx && boundedTo <= currentIdx) nextCurrentIndex = currentIdx + 1;
          }
          set({ playlist: nextPlaylist, currentIndex: nextCurrentIndex });
          return true;
      },
      clearPlaylist: () => {
          listeningSession.reset();
          const { audioRef } = get();
          if (audioRef?.current) {
              audioRef.current.pause();
              audioRef.current.src = '';
          }
          set({
              playlist: [],
              playbackCollectionKey: null,
              currentSong: null,
              currentIndex: -1,
              isPlaying: false,
              progress: 0,
              shouldAutoPlay: false,
              lyrics: [],
              lyricsStatus: 'idle',
              currentLyricIndex: 0,
              translationAvailable: false,
              translationSupported: false,
              lyricsResultRef: null,
              lyricSourceId: null,
              translationError: null,
              translationState: 'unavailable',
              translationStartedAt: null,
              resolvedLyricSource: null,
              lyricFormat: 'none',
              lyricSyncMode: 'none',
              lyricOffsetMs: 0,
              lyricInterludes: [],
          });
      },

      removePlaylistSong: (target) => {
          const { playlist, currentSong } = get();
          let index = -1;
          if (Number.isInteger(target)) {
              index = target;
          } else if (typeof target === 'string' || typeof target === 'number') {
              index = playlist.findIndex((song) => String(song?.id) === String(target));
          } else if (target && typeof target === 'object' && target.id != null) {
              index = playlist.findIndex((song) => String(song?.id) === String(target.id));
          }
          if (index < 0 || index >= playlist.length) return false;
          const removedSong = playlist[index];
          const currentIdx = resolveCurrentIndex();
          const nextPlaylist = playlist.filter((_, itemIndex) => itemIndex !== index);
          if (!nextPlaylist.some((item) => String(item?.id) === String(removedSong?.id))) {
              listeningSession.detach(removedSong);
          }
          if (nextPlaylist.length === 0) {
              set({ playlist: [], playbackCollectionKey: null, currentSong: null, currentIndex: -1, isPlaying: false, shouldAutoPlay: false, progress: 0 });
              return true;
          }
          // 以队列下标判断是否删的是当前播放项，避免同 id 其它副本被误删切歌。
          if (index !== currentIdx) {
              const nextCurrentIndex = currentIdx < 0 ? -1 : (index < currentIdx ? currentIdx - 1 : currentIdx);
              set({ playlist: nextPlaylist, currentIndex: nextCurrentIndex });
              return true;
          }

          // 优先选择原队列中的下一首可播歌；删除队尾时不能倒退重播本轮已听歌曲。
          const nextIndexInQueue = nextPlaylist.findIndex((song, i) => i >= index && isPlayableSong(song));
          if (nextIndexInQueue >= 0) {
              return selectSongForPlayback(nextPlaylist[nextIndexInQueue], { playlist: nextPlaylist, currentIndex: nextIndexInQueue });
          }

          const hadPlayableNext = nextPlaylist.some(isPlayableSong);
          set({ playlist: nextPlaylist, currentSong: null, currentIndex: -1, isPlaying: false, shouldAutoPlay: false, progress: 0 });
          if (hadPlayableNext) {
              const fallbackIndex = nextPlaylist.findLastIndex(isPlayableSong);
              return selectSongForPlayback(nextPlaylist[fallbackIndex], { playlist: nextPlaylist, currentIndex: fallbackIndex });
          }
          return true;
      },

      restorePlaylistSong: (song, index, { wasCurrent = false, previousProgress = 0, wasPlaying = false } = {}) => {
          if (!song || song.id == null) return false;
          const { playlist, currentSong } = get();
          // Duplicates are allowed in the queue: restoring a removed non-current
          // copy must succeed even when another copy of the same id is present.
          const safeIndex = Number.isInteger(index)
              ? Math.max(0, Math.min(index, playlist.length))
              : playlist.length;
          const nextPlaylist = [
              ...playlist.slice(0, safeIndex),
              song,
              ...playlist.slice(safeIndex),
          ];
          const prevCurrentIndex = resolveCurrentIndex();
          if (wasCurrent && !currentSong) {
              set({
                  playlist: nextPlaylist,
                  currentSong: song,
                  currentIndex: safeIndex,
                  progress: Number.isFinite(previousProgress) ? previousProgress : 0,
                  currentTime: Number.isFinite(previousProgress) ? previousProgress : 0,
                  isPlaying: false,
                  shouldAutoPlay: false,
              });
              return true;
          }
          const nextCurrentIndex = prevCurrentIndex >= 0 && safeIndex <= prevCurrentIndex
              ? prevCurrentIndex + 1
              : prevCurrentIndex;
          set({ playlist: nextPlaylist, currentIndex: nextCurrentIndex });
          return true;
      },

      isPlaying: false,
      setIsPlaying: makeSetter('isPlaying'),

      isBuffering: false,
      setIsBuffering: makeSetter('isBuffering'),

      progress: 0,
      currentTime: 0,
      setProgress: (val) => {
          const next = typeof val === 'function' ? val(get().progress) : val;
          set({ progress: next, currentTime: next });
      },

      duration: 0,
      setDuration: makeSetter('duration'),

      volume: 0.8,
      setVolume: makeSetter('volume'),

      playMode: 'loop',

      lyrics: [],
      setLyrics: makeSetter('lyrics'),

      lyricsStatus: 'idle',
      setLyricsStatus: makeSetter('lyricsStatus'),

      resolvedLyricSource: null,
      setResolvedLyricSource: makeSetter('resolvedLyricSource'),

      lyricFormat: 'none',
      setLyricFormat: makeSetter('lyricFormat'),

      lyricSyncMode: 'none',
      setLyricSyncMode: makeSetter('lyricSyncMode'),

      lyricOffsetMs: 0,
      setLyricOffsetMs: makeSetter('lyricOffsetMs'),
      lyricInterludes: [],
      setLyricInterludes: makeSetter('lyricInterludes'),
      setLyricsDocumentSnapshot: (snapshot) => set({
          lyrics: Array.isArray(snapshot.lyrics) ? snapshot.lyrics : [],
          lyricInterludes: snapshot.interludes || [],
          lyricsStatus: snapshot.status,
          resolvedLyricSource: snapshot.source,
          lyricFormat: snapshot.format,
          lyricSyncMode: snapshot.syncMode,
          lyricOffsetMs: Number.isInteger(snapshot.offsetMs) ? snapshot.offsetMs : 0,
          translationAvailable: Boolean(snapshot.translationAvailable),
          translationSupported: Boolean(snapshot.translationSupported),
          lyricsResultRef: snapshot.resultRef || null,
          lyricSourceId: snapshot.sourceId || null,
          translationError: snapshot.translationError || null,
          translationState: ['unavailable', 'missing', 'idle', 'pending', 'ready', 'failed', 'not_needed'].includes(snapshot.translationState)
              ? snapshot.translationState
              : 'unavailable',
          translationStartedAt: Number.isFinite(Date.parse(snapshot.translationStartedAt))
              ? new Date(snapshot.translationStartedAt).toISOString()
              : null,
      }),

      lyricsRefreshRevision: 0,
      requestLyricsRefresh: (songId) => {
          const { currentSong, lyricsRefreshRevision } = get();
          if (songId === undefined || songId === null
              || String(currentSong?.id) !== String(songId)) return false;
          set({
              lyricsRefreshRevision: Number.isSafeInteger(lyricsRefreshRevision)
                  && lyricsRefreshRevision < Number.MAX_SAFE_INTEGER
                  ? lyricsRefreshRevision + 1
                  : 1,
              translationAvailable: false,
              translationSupported: false,
              lyricsResultRef: null,
              lyricSourceId: null,
              translationError: null,
              translationState: 'unavailable',
              translationStartedAt: null,
          });
          return true;
      },

      currentLyricIndex: 0,
      setCurrentLyricIndex: makeSetter('currentLyricIndex'),

      translationAvailable: false,
      translationSupported: false,
      lyricsResultRef: null,
      lyricSourceId: null,
      translationError: null,
      setTranslationAvailable: makeSetter('translationAvailable'),
      setTranslationSupported: makeSetter('translationSupported'),
      setLyricsResultRef: makeSetter('lyricsResultRef'),
      setLyricSourceId: makeSetter('lyricSourceId'),
      setTranslationError: makeSetter('translationError'),

      translationState: 'unavailable',
      setTranslationState: makeSetter('translationState'),

      translationStartedAt: null,
      setTranslationStartedAt: makeSetter('translationStartedAt'),
      setTranslationSnapshot: ({ available, supported, state, startedAt, error }) => set({
          ...(supported === undefined ? {} : { translationSupported: Boolean(supported) }),
          ...(error === undefined ? {} : { translationError: error }),
          translationAvailable: Boolean(available),
          translationState: ['unavailable', 'missing', 'idle', 'pending', 'ready', 'failed', 'not_needed'].includes(state)
              ? state
              : 'unavailable',
          translationStartedAt: Number.isFinite(Date.parse(startedAt))
              ? new Date(startedAt).toISOString()
              : null,
      }),

      translationEnabled: false,
      setTranslationEnabled: makeSetter('translationEnabled'),

      isLyricsLoading: false,
      setIsLyricsLoading: makeSetter('isLyricsLoading'),

      audioRef: null,
      setAudioRef: makeSetter('audioRef'),

      shouldAutoPlay: false,
      setShouldAutoPlay: makeSetter('shouldAutoPlay'),

      tryPlay: () => {
          const { audioRef, progress, currentSong, playbackOwnershipGeneration } = get();
          const audio = audioRef?.current;
          if (!audio) return;
          if (!isPlayableSong(currentSong)) {
              get().cancelPendingPlayback();
              if (!audio.paused && typeof audio.pause === 'function') audio.pause();
              return;
          }
          const attempt = ++playbackAttempt, src = audio.src;
          const samePlayback = () => {
              const state = get();
              return state.audioRef?.current === audio && state.currentSong === currentSong
                  && audio.src === src && state.playbackOwnershipGeneration === playbackOwnershipGeneration;
          };
          if (progress > 0 && Math.abs(audio.currentTime - progress) > 0.5 && (!audio.duration || progress < audio.duration - 5)) {
              try {
                  audio.currentTime = progress;
              } catch (e) {
                  // ignore if audio element not ready to seek yet
              }
          }
          audio.play().then(() => {
              if (attempt === playbackAttempt && samePlayback()) set({ isPlaying: true });
              else if (attempt <= cancelledAttempt && playbackAttempt === cancelledAttempt && samePlayback()) audio.pause();
          }).catch(e => {
              if (attempt !== playbackAttempt || !samePlayback()) return;
              console.error("Play error:", e);
              set({ isPlaying: false });
              showToast(t("准备就绪，请点击播放键开始播放"));
          });
      },

      togglePlay: (e) => {
          e?.stopPropagation && e.stopPropagation();
          const { currentSong, playlist, audioRef, tryPlay } = get();
          const audio = audioRef?.current;
          if (!isPlayableSong(currentSong)) {
              const firstPlayable = playlist.find(isPlayableSong);
              if (!firstPlayable) {
                  get().pause();
                  return;
              }
              if (currentSong) {
                  get().switchToNextPlayable();
                  if (!isPlayableSong(get().currentSong)) {
                      selectSongForPlayback(firstPlayable, { playlist, switchDirection: 'next', currentIndex: playlist.indexOf(firstPlayable) });
                  }
                  return;
              }
              const playbackSong = withPlaybackQuality(firstPlayable);
              listeningSession.begin(playbackSong, { list: playlist });
              set({ currentSong: playbackSong, currentIndex: playlist.indexOf(firstPlayable), isPlaying: true, shouldAutoPlay: true });
          } else if (currentSong && audio) {
              if (isCleanExternalSong(currentSong)) {
                  const playbackSong = withPlaybackQuality(currentSong);
                  if (playbackSong !== currentSong) {
                      listeningSession.begin(playbackSong, { list: playlist });
                      set({ currentSong: playbackSong, isPlaying: true, shouldAutoPlay: true });
                      return;
                  }
              }
              if (audio.paused) {
                  set({ isPlaying: true });
                  tryPlay();
              } else {
                  audio.pause();
                  set({ isPlaying: false });
              }
          } else if (currentSong) {
              set({ isPlaying: !get().isPlaying });
          }
      },

      play: () => {
          const state = get();
          if (isCleanExternalSong(state.currentSong)) {
              state.togglePlay();
              return;
          }
          const { audioRef, tryPlay } = state;
          const audio = audioRef?.current;
          if (audio && audio.paused) {
              set({ isPlaying: true });
              tryPlay();
          } else if (!get().isPlaying) {
              get().togglePlay();
          }
      },

      pause: () => {
          revokePendingPlayback();
          const { audioRef } = get();
          const audio = audioRef?.current;
          if (audio && !audio.paused) audio.pause();
          set({ isPlaying: false, shouldAutoPlay: false });
      },

      cancelPendingPlayback: () => {
          revokePendingPlayback();
          set({ isPlaying: false, shouldAutoPlay: false });
      },

      toggleTranslation: () => {
          set({ translationEnabled: !get().translationEnabled });
      },

      playSong: (song, list, options = {}) => {
          if (!isPlayableSong(song)) return false;
          const playableList = Array.isArray(list) ? sanitizePlayableQueue(list) : null;
          const { playlist: previousQueue, currentSong: previousSong, playbackCollectionKey } = get();
          const activeIndex = resolveCurrentIndex();
          let targetIndex;
          if (playableList?.length) {
              targetIndex = resolvePlayableTargetIndex(list, playableList, song, options.queueIndex);
              if (targetIndex < 0) {
                  const byReference = playableList.indexOf(song);
                  targetIndex = byReference >= 0 ? byReference : playableList.findIndex((item) => item.id === song.id);
              }
          } else if (Number.isInteger(options.queueIndex) && options.queueIndex >= 0) {
              targetIndex = options.queueIndex;
          }
          // Kugou-style toggle play/pause: clicking the active song in the SAME collection context
          // (same collectionKey or identical playable track sequence at the same index) toggles playback
          // instead of replacing the queue or restarting from 0:00. Cross-collection replaces.
          if (
              playableList?.length > 0 &&
              !options.forceRestart &&
              previousSong &&
              String(previousSong.id) === String(song.id) &&
              targetIndex === activeIndex
          ) {
              const conflictingCollectionKey = Boolean(
                  options.collectionKey && playbackCollectionKey && options.collectionKey !== playbackCollectionKey
              );
              const sameCollectionKey = Boolean(options.collectionKey && playbackCollectionKey === options.collectionKey);
              const sameQueueSequence = previousQueue.length === playableList.length
                  && previousQueue.every((item, i) => String(item.id) === String(playableList[i].id));
              if (!conflictingCollectionKey && (sameCollectionKey || sameQueueSequence)) {
                  get().togglePlay();
                  return true;
              }
          }
          if (playableList && playableList.length > 0) {
              const prevIds = previousQueue.map((item) => String(item.id)).join(',');
              const nextIds = playableList.map((item) => String(item.id)).join(',');
              if (previousQueue.length > 0 && prevIds !== nextIds && !options.skipHistorySnapshot) {
                  usePlayHistoryStore.getState().recordPastQueue({
                      songs: previousQueue,
                      currentSong: previousSong,
                      label: options.previousQueueLabel || '',
                  });
              }
          }
          return selectSongForPlayback(song, {
              ...(playableList ? { playlist: playableList } : {}),
              ...(targetIndex >= 0 ? { currentIndex: targetIndex } : {}),
              playbackCollectionKey: playableList?.length ? options.collectionKey || null : null,
          }, playableList?.length ? { list: playableList, origin: options.origin } : { direct: true });
      },

      // A2：把目标歌插入权威当前位置 + 1 并立即播放新插入的这一份；不去重、不移动原队列项。
      // 若点击的正是当前正在播放的曲目，采用酷狗式切换播放/暂停（不插副本、不重头）。
      playSingleAsNext: (song) => {
          if (!isPlayableSong(song)) return false;
          const { playlist, currentSong } = get();
          if (!currentSong || !playlist.length) {
              return get().playSong(song, [song]);
          }
          if (String(currentSong.id) === String(song.id)) {
              get().togglePlay();
              return true;
          }
          if (!playlist.some((item) => String(item?.id) === String(song?.id))) {
              listeningSession.detach(song);
          }
          const currentIndex = resolveCurrentIndex();
          const insertIndex = currentIndex >= 0 ? currentIndex + 1 : 0;
          const nextQueue = [
              ...playlist.slice(0, insertIndex),
              song,
              ...playlist.slice(insertIndex),
          ];
          return selectSongForPlayback(song, { playlist: nextQueue, currentIndex: insertIndex, playbackCollectionKey: null }, { direct: true });
      },

      enqueueSongs: (songsOrSong, options = {}) => {
          const list = Array.isArray(songsOrSong) ? songsOrSong : (songsOrSong ? [songsOrSong] : []);
          const playable = sanitizePlayableQueue(list).filter(isPlayableSong);
          if (!playable.length) return { action: 'reject', count: 0 };
          const { playlist, currentSong } = get();
          if (!currentSong && playlist.length === 0) {
              selectSongForPlayback(playable[0], { playlist: playable, currentIndex: 0, playbackCollectionKey: options.collectionKey || null },
                  { list: playable, origin: options.origin });
              return { action: 'play', count: playable.length };
          }
          const result = planQueueEdit(playlist, currentSong, playable, 'append', { currentIndex: resolveCurrentIndex() });
          if (result.action === 'update') {
              for (const id of result.affectedSongIds) {
                  if (!playlist.some((item) => String(item?.id) === String(id))) {
                      listeningSession.detach({ id });
                  }
              }
              set({ playlist: result.playlist, currentIndex: result.currentIndex });
              return { action: 'append', count: playable.length };
          }
          return { action: result.action, count: 0 };
      },

      playShuffled: (list, options) => {
          const playable = sanitizePlayableQueue(list).filter(isPlayableSong);
          if (!playable.length) return false;
          const shuffled = [...playable];
          for (let index = shuffled.length - 1; index > 0; index -= 1) {
              const swapIndex = Math.floor(Math.random() * (index + 1));
              [shuffled[index], shuffled[swapIndex]] = [shuffled[swapIndex], shuffled[index]];
          }
          return get().playSong(shuffled[0], shuffled, options);
      },

      // A3：仅在当前播放位置之后插入一份副本，不打断播放、不去重、不排除当前曲；只有队列为空时才开始播放。
      insertAndPlay: (song, e = null) => {
          e?.stopPropagation && e.stopPropagation();
          const { playlist, currentSong } = get();
          const currentIndex = resolveCurrentIndex();
          const insertion = planInsertNext(playlist, currentSong, song, { currentIndex });

          if (insertion.action === 'play') {
              return selectSongForPlayback(song, { playlist: insertion.playlist, currentIndex: 0 }, { list: insertion.playlist });
          }
          if (insertion.action !== 'queue') {
              return false;
          }

          if (!playlist.some((item) => String(item?.id) === String(song?.id))) {
              listeningSession.detach(song);
          }
          // 仅更新播放队列，绝对不改变 currentSong、当前下标和当前的播放状态
          set({ playlist: insertion.playlist, currentIndex: insertion.currentIndex });
          return true;
      },

      handleModeChange: (mode = null) => {
          const { playMode } = get();
          let nextMode;
          if (isPlaybackMode(mode)) {
              nextMode = mode;
          } else {
              const nextIndex = (PLAYBACK_MODES.indexOf(playMode) + 1) % PLAYBACK_MODES.length;
              nextMode = PLAYBACK_MODES[nextIndex];
          }
          set({ playMode: nextMode });
          const modeName = PLAYBACK_MODE_NAMES[nextMode];
          showToast(t("已切换为：{p0}", { p0: (modeName) }));
      },

      switchToNextPlayable: () => {
          const { playlist } = get();
          const currentIndex = resolveCurrentIndex();
          const nextIndex = playlist.findIndex((song, index) => index > currentIndex && isPlayableSong(song));
          if (nextIndex >= 0) {
              return selectSongForPlayback(playlist[nextIndex], { playlist, switchDirection: 'next', currentIndex: nextIndex });
          }
          // 后面没有可播歌：暂停并保留队列与当前曲目，不回绕重播本轮已听歌曲。
          get().pause();
          return false;
      },

      playNext: (e = null) => {
          e?.stopPropagation && e.stopPropagation();
          const { playlist, playMode, currentSong, audioRef } = get();
          const playableIndices = [];
          playlist.forEach((song, index) => { if (isPlayableSong(song)) playableIndices.push(index); });
          if (!playableIndices.length) {
              get().pause();
              return;
          }

          const applyNext = (song, index) => selectSongForPlayback(
              song,
              { switchDirection: 'next', currentIndex: index },
              { forceReload: e?.type === 'error', repeat: e?.type === 'ended' }
          );
          const isAutoAdvance = e?.type === 'ended';
          if (isAutoAdvance && playMode === 'single' && isPlayableSong(currentSong)) {
              listeningSession.begin(currentSong, { repeat: true });
              if (audioRef?.current) {
                  audioRef.current.currentTime = 0;
                  get().tryPlay();
                  set({ shouldAutoPlay: false });
              }
              return;
          }

          const currentIndex = resolveCurrentIndex();

          if (playMode === 'random' && playableIndices.length > 1) {
              let nextIdx = currentIndex;
              while (!isPlayableSong(playlist[nextIdx]) || nextIdx === currentIndex) {
                  nextIdx = playableIndices[Math.floor(Math.random() * playableIndices.length)];
              }
              applyNext(playlist[nextIdx], nextIdx);
              return;
          }

          const afterCurrent = playableIndices.find(index => index > currentIndex);
          if (afterCurrent !== undefined) {
              applyNext(playlist[afterCurrent], afterCurrent);
          } else {
              if (playMode === 'loop' || playMode === 'random') {
                  applyNext(playlist[playableIndices[0]], playableIndices[0]);
              } else {
                  if (isAutoAdvance) {
                      get().pause();
                      set({ progress: 0 });
                      if (audioRef?.current) audioRef.current.currentTime = 0;
                  } else {
                      applyNext(playlist[playableIndices[0]], playableIndices[0]);
                  }
              }
          }
      },

      playPrev: (e) => {
          e?.stopPropagation && e.stopPropagation();
          const { playlist, playMode, currentSong, audioRef } = get();
          const playableIndices = [];
          playlist.forEach((song, index) => { if (isPlayableSong(song)) playableIndices.push(index); });
          if (!playableIndices.length) {
              get().pause();
              return;
          }

          const applyNext = (song, index) => selectSongForPlayback(song, { switchDirection: 'prev', currentIndex: index });
          const currentIndex = resolveCurrentIndex();
          if (playMode === 'random' && playableIndices.length > 1) {
              let nextIdx = currentIndex;
              while (!isPlayableSong(playlist[nextIdx]) || nextIdx === currentIndex) {
                  nextIdx = playableIndices[Math.floor(Math.random() * playableIndices.length)];
              }
              applyNext(playlist[nextIdx], nextIdx);
              return;
          }

          const beforeCurrent = [...playableIndices].reverse().find(index => index < currentIndex);
          if (beforeCurrent !== undefined) {
              applyNext(playlist[beforeCurrent], beforeCurrent);
          } else if (isPlayableSong(currentSong) && currentIndex >= 0) {
              if (audioRef?.current) {
                  audioRef.current.currentTime = 0;
                  get().tryPlay();
              }
              set({ progress: 0, isPlaying: true, shouldAutoPlay: false });
          } else {
              // 当前为灰歌且之前没有可播歌时，「上一首」不应向后跳到后面的歌。
              get().pause();
          }
      },

      nextTrack: (e = null) => get().playNext(e),
      prevTrack: (e = null) => get().playPrev(e),
    };
    },
    {
      name: 'musicPlayer_player',
      version: 1,
      migrate: () => undefined,
      storage: createPlayerPersistenceStorage(() => throttledLocalStorage),
      partialize: (state) => ({
        currentSong: cleanSongAudioUrl(state.currentSong),
        playlist: cleanPlaylistAudioUrls(state.playlist),
        currentIndex: state.currentIndex,
        volume: state.volume,
        playMode: state.playMode,
        translationEnabled: state.translationEnabled,
      }),
      // IndexedDB 保存跨站播放上下文；Local Storage 保存当前播放器偏好与会话恢复数据。
      merge: (persisted, current) => {
        // 与队列成员判定一致：恢复当前曲只看结构流引用；是否可播交给运行时资格与 reconcile。
        const currentSong = hasStreamReference(persisted?.currentSong)
          ? cleanSongAudioUrl(persisted.currentSong)
          : current.currentSong;
        const playlist = Array.isArray(persisted?.playlist)
          ? sanitizePlayableQueue(cleanPlaylistAudioUrls(persisted.playlist))
          : current.playlist;
        return {
          ...current,
          currentSong,
          playlist,
          currentIndex: resolveQueueIndex(playlist, currentSong, persisted?.currentIndex),
          volume: Number.isFinite(persisted?.volume) ? persisted.volume : current.volume,
          playMode: isPlaybackMode(persisted?.playMode)
            ? persisted.playMode
            : current.playMode,
          translationEnabled: typeof persisted?.translationEnabled === 'boolean'
            ? persisted.translationEnabled
            : current.translationEnabled,
        };
      },
    }
  )
);
