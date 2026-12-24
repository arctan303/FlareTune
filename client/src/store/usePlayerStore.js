import { createQueueContinuationRegistry } from './queueContinuation.js';
import { createListeningSession } from './listeningSession.js';
import { t } from '../i18n/index.js';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { useUIStore, showToast } from './useUIStore.js';
import { hasStreamReference, isPlayableSong } from '../utils.js';
import { planInsertNext, planQueueEdit, reorderQueue, sanitizePlayableQueue } from './playerQueue.js';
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

      // 歌曲切换只更新状态，由 React 的 <audio src={...}> 负责加载。
      // Store 再写一次 audio.src 会与 React 提交产生竞态并中断首次 play()。
      const selectSongForPlayback = (song, extraState = {}, options = {}) => {
          if (!isPlayableSong(song)) return false;
          const playbackSong = withPlaybackQuality(song);
          const { currentSong, audioRef, playlist: curPlaylist } = get();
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
              const effectivePlaylist = extraState.playlist || curPlaylist;
              const oldIdx = effectivePlaylist.findIndex(s => s.id === currentSong?.id);
              const newIdx = effectivePlaylist.findIndex(s => s.id === playbackSong?.id);
              computedDirection = (oldIdx >= 0 && newIdx >= 0 && newIdx < oldIdx) ? 'prev' : 'next';
          }

          set({
              switchDirection: computedDirection || 'next',
              ...extraState,
              ...lyricsResetState,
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

      const continuation = createQueueContinuationRegistry();
      let playbackAttempt = 0, cancelledAttempt = 0;
      const revokePendingPlayback = () => { cancelledAttempt = ++playbackAttempt; };
      let snapshotRevision = 0, lastQueue = null, lastSong = null, lastMode = null, lastReady = null, lastOwner = null;
      const contextOwner = () => {
          const session = useUIStore.getState().authSession;
          return session?.authenticated ? JSON.stringify([session.user?.accountId, session.user?.role, session.csrfToken]) : '';
      };
      const copy = value => value == null ? null : JSON.parse(JSON.stringify(value));
      const queueSnapshot = () => {
          const state = get();
          const owner = contextOwner();
          const ready = state.queueContextReady === true && !!owner && state.queueContextOwner === owner;
          if (state.playlist !== lastQueue || state.currentSong !== lastSong || state.playMode !== lastMode
              || ready !== lastReady || owner !== lastOwner) {
              snapshotRevision++; lastQueue = state.playlist; lastSong = state.currentSong;
              lastMode = state.playMode; lastReady = ready; lastOwner = owner;
          }
          return { currentSong: copy(state.currentSong), queue: state.playlist.map(copy),
              isPlaying: state.isPlaying, playMode: state.playMode, revision: snapshotRevision,
              ready, waitingForContinuation: continuation.isWaiting() };
      };
      const notify = event => continuation.notify(event, queueSnapshot());

      return {
      // Runtime-only ownership. A restored/new playback may reuse the same
      // cached song and audio URL; retired plugin cleanup must distinguish it.
      playbackOwnershipGeneration: 0,
      listeningSession,
      playbackCollectionKey: null,
      queueContextReady: false,
      queueContextOwner: null,
      setQueueContextReady: value => {
          const ready = value === true;
          const owner = ready ? contextOwner() : null;
          if (!ready) continuation.consumed();
          if (!ready || get().queueContextOwner !== owner) listeningSession.reset();
          if (get().queueContextReady !== ready || get().queueContextOwner !== owner) snapshotRevision++;
          set({ queueContextReady: ready, queueContextOwner: owner,
              ...(!ready || get().queueContextOwner !== owner ? { playbackCollectionKey: null } : {}),
              ...(ready && (!get().queueContextReady || get().queueContextOwner !== owner)
                  ? { playbackOwnershipGeneration: get().playbackOwnershipGeneration + 1 } : {}) });
      },
      getQueueSnapshot: queueSnapshot,
      registerQueueContinuation: (callbacks, isCurrent) => continuation.register(callbacks, isCurrent),
      setQueueSequence: () => { set({ playMode: 'sequence' }); continuation.prepare(); },
      trimQueueAfterCurrent: () => {
          const { playlist, currentSong } = get();
          const index = playlist.findIndex(song => String(song.id) === String(currentSong?.id));
          if (index >= 0) {
              playlist.slice(index + 1).forEach(listeningSession.detach);
              set({ playlist: playlist.slice(0, index + 1) });
          }
          return queueSnapshot();
      },
      startQueueContinuation: songs => {
          const playlist = sanitizePlayableQueue(songs).filter(isPlayableSong);
          if (!playlist.length) return false;
          continuation.prepare();
          return selectSongForPlayback(playlist[0], { playlist, playMode: 'sequence', playbackCollectionKey: null }, { list: playlist });
      },
      appendQueueContinuation: (songs, options = {}) => {
          const snapshot = queueSnapshot();
          const actualId = snapshot.currentSong?.id == null ? null : String(snapshot.currentSong.id);
          const expectedId = options.expectedCurrentSongId == null ? null : String(options.expectedCurrentSongId);
          if ((Object.hasOwn(options, 'expectedCurrentSongId') && actualId !== expectedId)
              || (options.expectedRevision !== undefined && snapshot.revision !== options.expectedRevision)) {
              return { added: [], snapshot, stale: true };
          }
          const { playlist, currentSong } = get();
          const currentIndex = playlist.findIndex(song => String(song.id) === actualId);
          const boundary = currentIndex >= 0 ? currentIndex : continuation.isWaiting() ? playlist.length : 0;
          const played = playlist.slice(0, boundary), queued = playlist.slice(boundary);
          const occupied = new Set((options.relocatePlayedDuplicates ? queued : playlist).map(song => String(song.id)));
          const added = sanitizePlayableQueue(songs).filter(song => {
              const id = String(song.id); if (occupied.has(id)) return false;
              occupied.add(id); return true;
          });
          const renewed = new Set(added.map(song => String(song.id)));
          const next = options.relocatePlayedDuplicates
              ? [...played.filter(song => !renewed.has(String(song.id))), ...queued, ...added]
              : [...playlist, ...added];
          const shouldResume = options.resume === true && continuation.canResume();
          if (added.length) {
              added.forEach(listeningSession.detach);
              const playableAdded = added.filter(isPlayableSong);
              if (!playableAdded.length) {
                  // 续播批次整批不可播：不消耗续播机会、不抢占当前播放或当前曲状态。
                  set({ playlist: next });
              } else {
                  const waiting = continuation.isWaiting();
                  continuation.consumed();
                  if (shouldResume) selectSongForPlayback(playableAdded[0], { playlist: next });
                  else if (waiting && !currentSong) set({ playlist: next, currentSong: playableAdded[0], isPlaying: false, shouldAutoPlay: false });
                  else set({ playlist: next });
              }
          }
          return { added: added.map(copy), snapshot: queueSnapshot() };
      },
      legacyPluginPreferences: {},
      getLegacyPluginPreferences: pluginId => copy(get().legacyPluginPreferences?.[pluginId]) || {},
      currentSong: null,
      switchDirection: 'next',
      setCurrentSong: (song) => {
          if (song && !isPlayableSong(song)) return false;
          const prev = get().currentSong;
          if (song && (!prev || prev.id !== song.id)) {
              set({
                  currentSong: song,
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
              set({ currentSong: song });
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
          if (affectedSongIds) {
              for (const id of affectedSongIds) listeningSession.detach({ id });
          } else listeningSession.clearQueue();
          set({ playlist: nextPlaylist, playbackCollectionKey: null });
          notify(nextPlaylist.length ? 'onExplicitPlay' : 'onQueueCleared');
      },
      reorderPlaylist: (fromIndex, toIndex) => {
          const { playlist } = get();
          const nextPlaylist = reorderQueue(playlist, fromIndex, toIndex);
          if (nextPlaylist === playlist) return false;
          set({ playlist: nextPlaylist });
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
          notify('onQueueCleared');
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
          listeningSession.detach(removedSong);
          const nextPlaylist = playlist.filter((_, itemIndex) => itemIndex !== index);
          if (nextPlaylist.length === 0) {
              set({ playlist: [], playbackCollectionKey: null, currentSong: null, isPlaying: false, shouldAutoPlay: false, progress: 0 });
              notify('onQueueCleared');
              return true;
          }
          if (String(removedSong?.id) !== String(currentSong?.id)) {
              set({ playlist: nextPlaylist });
              return true;
          }

          // 优先选择原队列中的下一首可播歌；删除队尾时不能倒退重播本轮已听歌曲。
          const nextSong = nextPlaylist.slice(index).find(isPlayableSong) || null;
          if (nextSong) return selectSongForPlayback(nextSong, { playlist: nextPlaylist });

          // A provider can continue a deleted current tail without replaying
          // an already played item. An unrelated queue retains old semantics.
          const hadPlayableNext = nextPlaylist.some(isPlayableSong);
          set({ playlist: nextPlaylist, currentSong: null, isPlaying: false, shouldAutoPlay: false, progress: 0 });
          const accepted = notify('onQueueEnd');
          if (!accepted && hadPlayableNext) {
              const fallback = [...nextPlaylist].reverse().find(isPlayableSong);
              return selectSongForPlayback(fallback, { playlist: nextPlaylist });
          }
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
                      selectSongForPlayback(firstPlayable, { playlist, switchDirection: 'next' });
                  }
                  return;
              }
              const playbackSong = withPlaybackQuality(firstPlayable);
              listeningSession.begin(playbackSong, { list: playlist });
              set({ currentSong: playbackSong, isPlaying: true, shouldAutoPlay: true });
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
                  notify('onPause');
                  audio.pause();
                  set({ isPlaying: false });
              }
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
          notify('onPause');
          const { audioRef } = get();
          const audio = audioRef?.current;
          if (audio && !audio.paused) audio.pause();
          set({ isPlaying: false, shouldAutoPlay: false });
      },

      // A user pause revokes pending autoplay even while audio is already
      // stopped at queue end; late provider results may append but not resume.
      cancelPendingPlayback: () => {
          revokePendingPlayback();
          notify('onPause');
          set({ isPlaying: false, shouldAutoPlay: false });
      },

      toggleTranslation: () => {
          set({ translationEnabled: !get().translationEnabled });
      },

      playSong: (song, list, options = {}) => {
          if (!isPlayableSong(song)) return false;
          const playableList = Array.isArray(list) ? sanitizePlayableQueue(list) : null;
          if (playableList && playableList.length > 0) {
              const { playlist: previousQueue, currentSong: previousSong } = get();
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
          notify('onExplicitPlay');
          return selectSongForPlayback(song, {
              ...(playableList ? { playlist: playableList } : {}),
              playbackCollectionKey: playableList?.length ? options.collectionKey || null : null,
          }, playableList?.length ? { list: playableList, origin: options.origin } : { direct: true });
      },

      playSingleAsNext: (song) => {
          if (!isPlayableSong(song)) return false;
          const { playlist, currentSong } = get();
          if (!currentSong || !playlist.length) {
              return get().playSong(song, [song]);
          }
          listeningSession.detach(song);
          if (String(currentSong.id) === String(song.id)) {
              notify('onExplicitPlay');
              return selectSongForPlayback(song, { playbackCollectionKey: null }, { direct: true });
          }
          const insertion = planInsertNext(playlist, currentSong, song);
          const nextQueue = insertion.action === 'queue' || insertion.action === 'play'
              ? insertion.playlist
              : [song, ...playlist.filter((item) => String(item.id) !== String(song.id))];
          notify('onExplicitPlay');
          return selectSongForPlayback(song, { playlist: nextQueue, playbackCollectionKey: null }, { direct: true });
      },

      enqueueSongs: (songsOrSong, options = {}) => {
          const list = Array.isArray(songsOrSong) ? songsOrSong : (songsOrSong ? [songsOrSong] : []);
          const playable = sanitizePlayableQueue(list).filter(isPlayableSong);
          if (!playable.length) return { action: 'reject', count: 0 };
          const { playlist, currentSong } = get();
          if (!currentSong && playlist.length === 0) {
              notify('onExplicitPlay');
              selectSongForPlayback(playable[0], { playlist: playable, playbackCollectionKey: options.collectionKey || null },
                  { list: playable, origin: options.origin });
              return { action: 'play', count: playable.length };
          }
          const result = planQueueEdit(playlist, currentSong, playable, 'append');
          if (result.action === 'update') {
              for (const id of result.affectedSongIds) listeningSession.detach({ id });
              set({ playlist: result.playlist });
              return { action: 'append', count: result.affectedSongIds.length || playable.length };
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

      insertAndPlay: (song, e = null) => {
          e?.stopPropagation && e.stopPropagation();
          const { playlist, currentSong } = get();
          const insertion = planInsertNext(playlist, currentSong, song);

          if (insertion.action === 'play') {
              notify('onExplicitPlay');
              return selectSongForPlayback(song, { playlist: insertion.playlist }, { list: insertion.playlist });
          }
          if (insertion.action !== 'queue') {
              return false;
          }

          listeningSession.detach(song);
          // 仅更新播放队列，绝对不改变 currentSong 和当前的播放状态
          set({ playlist: insertion.playlist });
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
          notify('onModeChange');
          const modeName = PLAYBACK_MODE_NAMES[nextMode];
          showToast(t("已切换为：{p0}", { p0: (modeName) }));
      },

      switchToNextPlayable: () => {
          const { playlist, currentSong } = get();
          const currentIndex = playlist.findIndex(song => String(song.id) === String(currentSong?.id));
          const nextSong = playlist.slice(currentIndex + 1).find(isPlayableSong);
          if (nextSong) {
              return selectSongForPlayback(nextSong, { playlist, switchDirection: 'next' });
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

          const applyNext = (song) => selectSongForPlayback(
              song,
              { switchDirection: 'next' },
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

          const currentIndex = playlist.findIndex(s => s.id === currentSong?.id);

          if (playMode === 'random' && playableIndices.length > 1) {
              let nextIdx = currentIndex;
              while (!isPlayableSong(playlist[nextIdx]) || nextIdx === currentIndex) {
                  nextIdx = playableIndices[Math.floor(Math.random() * playableIndices.length)];
              }
              applyNext(playlist[nextIdx]);
              return;
          }

          const afterCurrent = playableIndices.find(index => index > currentIndex);
          if (afterCurrent !== undefined) {
              applyNext(playlist[afterCurrent]);
          } else {
              if (playMode === 'sequence' && notify('onQueueEnd')) {
                  set({ isPlaying: false, progress: 0, shouldAutoPlay: false });
                  if (audioRef?.current) audioRef.current.currentTime = 0;
                  return;
              }
              if (playMode === 'loop' || playMode === 'random') {
                  applyNext(playlist[playableIndices[0]]);
              } else {
                  if (isAutoAdvance) {
                      get().pause();
                      set({ progress: 0 });
                      if (audioRef?.current) audioRef.current.currentTime = 0;
                  } else {
                      applyNext(playlist[playableIndices[0]]);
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

          const applyNext = (song) => selectSongForPlayback(song, { switchDirection: 'prev' });
          const currentIndex = playlist.findIndex(s => s.id === currentSong?.id);
          if (playMode === 'random' && playableIndices.length > 1) {
              let nextIdx = currentIndex;
              while (!isPlayableSong(playlist[nextIdx]) || nextIdx === currentIndex) {
                  nextIdx = playableIndices[Math.floor(Math.random() * playableIndices.length)];
              }
              applyNext(playlist[nextIdx]);
              return;
          }

          const beforeCurrent = [...playableIndices].reverse().find(index => index < currentIndex);
          if (beforeCurrent !== undefined) {
              applyNext(playlist[beforeCurrent]);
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
        volume: state.volume,
        playMode: state.playMode,
        translationEnabled: state.translationEnabled,
        legacyPluginPreferences: state.legacyPluginPreferences,
      }),
      // IndexedDB 保存跨站播放上下文；Local Storage 保存当前播放器偏好与会话恢复数据。
      merge: (persisted, current) => ({
        ...current,
        // 与队列成员判定一致：恢复当前曲只看结构流引用；是否可播交给运行时资格与 reconcile。
        currentSong: hasStreamReference(persisted?.currentSong)
          ? cleanSongAudioUrl(persisted.currentSong)
          : current.currentSong,
        playlist: Array.isArray(persisted?.playlist)
          ? sanitizePlayableQueue(cleanPlaylistAudioUrls(persisted.playlist))
          : current.playlist,
        volume: Number.isFinite(persisted?.volume) ? persisted.volume : current.volume,
        playMode: isPlaybackMode(persisted?.playMode)
          ? persisted.playMode
          : current.playMode,
        translationEnabled: typeof persisted?.translationEnabled === 'boolean'
          ? persisted.translationEnabled
          : current.translationEnabled,
        // One-way migration only: old enabled/request/autoplay state never
        // authorizes a plugin. Its previous language/batch are passive data.
        legacyPluginPreferences: persisted?.legacyPluginPreferences || {
          roam: { language: typeof persisted?.randomRoam?.language === 'string' ? persisted.randomRoam.language : 'all',
            batchSize: Number.isInteger(persisted?.randomRoam?.batchSize) ? persisted.randomRoam.batchSize : 10 },
        },
      }),
    }
  )
);
