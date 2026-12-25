import test from 'node:test';
import assert from 'node:assert/strict';

const storageValues = new Map();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (key) => storageValues.get(key) ?? null,
    setItem: (key, value) => storageValues.set(key, String(value)),
    removeItem: (key) => storageValues.delete(key),
  },
});
Object.defineProperty(globalThis, 'window', {
  configurable: true,
  value: { localStorage: globalThis.localStorage },
});
Object.defineProperty(globalThis, 'document', {
  configurable: true,
  value: {
    documentElement: {
      classList: { contains: () => false },
    },
  },
});
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: {},
});

const { usePlayerStore } = await import('./usePlayerStore.js');
const makeSong = (id) => ({ id, title: id, audio_url: `/${id}.mp3` });

const resetStore = () => {
  usePlayerStore.setState({
    playlist: [],
    playbackCollectionKey: null,
    currentSong: null,
    progress: 0,
    isPlaying: false,
    shouldAutoPlay: false,
    playMode: 'sequence',
    audioRef: null,
    lyrics: [],
    lyricsStatus: 'idle',
    resolvedLyricSource: null,
    lyricFormat: 'none',
    lyricSyncMode: 'none',
    lyricOffsetMs: 0,
    lyricsRefreshRevision: 0,
    translationAvailable: false,
    translationState: 'unavailable',
    translationStartedAt: null,
    translationEnabled: false,
    queueContextReady: true,
  });
};

test('detail playback keeps the named collection across queue playback and clears it on replacement', () => {
  resetStore();
  const songs = [makeSong('shared'), makeSong('next')];
  const player = usePlayerStore.getState();

  assert.equal(player.playSong(songs[0], songs, { collectionKey: 'playlist:member:a' }), true);
  assert.equal(usePlayerStore.getState().playbackCollectionKey, 'playlist:member:a');
  player.reorderPlaylist(0, 1);
  assert.equal(usePlayerStore.getState().playbackCollectionKey, 'playlist:member:a');

  assert.equal(player.playShuffled(songs, { collectionKey: 'playlist:member:b' }), true);
  assert.equal(usePlayerStore.getState().playbackCollectionKey, 'playlist:member:b');
  assert.equal(player.playSong(songs[0], [songs[0]]), true);
  assert.equal(usePlayerStore.getState().playbackCollectionKey, null);

  player.playSong(songs[0], songs, { collectionKey: 'album:local:test' });
  player.clearPlaylist();
  assert.equal(usePlayerStore.getState().playbackCollectionKey, null);
});

test('only a qualified queue play consumes its manual visit and inserted songs do not inherit that origin', () => {
  resetStore();
  const player = usePlayerStore.getState();
  const active = () => player.listeningSession.current(usePlayerStore.getState().currentSong);
  const list = ['skipped', 'second', 'third', 'fourth'].map(makeSong);
  const origin = { kind: 'artist', id: 'art_1' };
  player.playSong(list[0], list, { origin });
  assert.equal(active().mode, 'manual');
  const stale = active();
  player.playNext();
  player.listeningSession.qualified(stale);
  assert.equal(active().mode, 'manual');
  assert.equal(active().origin, origin);
  player.listeningSession.qualified(active());
  player.playSingleAsNext(makeSong('discovery'));
  assert.deepEqual([active().mode, active().origin], ['manual', undefined]);
  player.playNext({ type: 'ended' });
  assert.deepEqual([active().id, active().mode, active().origin], ['third', 'auto', origin]);
  player.insertAndPlay(makeSong('inserted'));
  player.playNext({ type: 'ended' });
  assert.deepEqual([active().mode, active().origin], ['auto', undefined]);
  player.playNext({ type: 'ended' });
  assert.deepEqual([active().id, active().mode, active().origin], ['fourth', 'auto', origin]);
  player.setQueueContextReady(false);
  assert.deepEqual([active().mode, active().origin], ['auto', undefined]);
});

test('one-track replays remain distinct receipts without extra visits or persisted intent', () => {
  resetStore();
  const player = usePlayerStore.getState();
  const song = makeSong('only');
  const origin = { kind: 'playlist', id: 'tiny' };
  assert.equal(player.enqueueSongs([song], { origin }).action, 'play');
  const first = player.listeningSession.current(song);
  assert.deepEqual([first.mode, first.origin], ['manual', origin]);
  player.listeningSession.qualified(first);
  for (const playMode of ['single', 'loop']) {
    usePlayerStore.setState({ playMode });
    player.playNext({ type: 'ended' });
    const next = player.listeningSession.current(song);
    assert.notStrictEqual(next, first);
    assert.deepEqual([next.mode, next.origin], ['repeat', origin]);
  }
  player.playSong(song, [song], { origin });
  assert.equal(player.listeningSession.current(song).mode, 'manual');
  const stored = usePlayerStore.persist.getOptions().partialize(usePlayerStore.getState());
  assert.equal(stored.listeningSession, undefined);
  assert.equal(JSON.stringify(stored).includes('tiny'), false);
});

test('switching songs resets all resolved lyric document metadata', () => {
  resetStore();
  usePlayerStore.setState({
    currentSong: makeSong('a'),
    resolvedLyricSource: 'custom_krc',
    lyricFormat: 'krc',
    lyricSyncMode: 'word',
    lyricOffsetMs: 350,
    translationAvailable: true,
    translationState: 'ready',
    translationStartedAt: '2026-09-11T00:00:00.000Z',
  });

  usePlayerStore.getState().setCurrentSong(makeSong('b'));

  const state = usePlayerStore.getState();
  assert.equal(state.resolvedLyricSource, null);
  assert.equal(state.lyricFormat, 'none');
  assert.equal(state.lyricSyncMode, 'none');
  assert.equal(state.lyricOffsetMs, 0);
  assert.equal(state.translationAvailable, false);
  assert.equal(state.translationState, 'unavailable');
  assert.equal(state.translationStartedAt, null);
});

test('requestLyricsRefresh ignores a non-current song without changing lyric asset state', () => {
  resetStore();
  usePlayerStore.setState({
    currentSong: makeSong('current'),
    lyricsRefreshRevision: 7,
    translationAvailable: true,
    translationState: 'ready',
  });

  assert.equal(usePlayerStore.getState().requestLyricsRefresh('other'), false);
  const state = usePlayerStore.getState();
  assert.equal(state.lyricsRefreshRevision, 7);
  assert.equal(state.translationAvailable, true);
  assert.equal(state.translationState, 'ready');
});

test('requestLyricsRefresh increments only the current song and clears asset translation availability', () => {
  resetStore();
  usePlayerStore.setState({
    currentSong: makeSong('current'),
    lyricsRefreshRevision: 3,
    translationAvailable: true,
    translationState: 'ready',
    translationStartedAt: '2026-09-11T00:00:00.000Z',
    translationEnabled: true,
  });

  assert.equal(usePlayerStore.getState().requestLyricsRefresh('current'), true);
  const state = usePlayerStore.getState();
  assert.equal(state.lyricsRefreshRevision, 4);
  assert.equal(state.translationAvailable, false);
  assert.equal(state.translationState, 'unavailable');
  assert.equal(state.translationStartedAt, null);
  assert.equal(state.translationEnabled, true, 'refresh preserves the user translation preference');
});

test('setTranslationEnabled updates translationEnabled with direct and functional values', () => {
  resetStore();
  const store = usePlayerStore.getState();
  assert.equal(store.translationEnabled, false);
  store.setTranslationEnabled(true);
  assert.equal(usePlayerStore.getState().translationEnabled, true);
  usePlayerStore.getState().setTranslationEnabled(false);
  assert.equal(usePlayerStore.getState().translationEnabled, false);
  usePlayerStore.getState().setTranslationEnabled((prev) => !prev);
  assert.equal(usePlayerStore.getState().translationEnabled, true);
});

test('translation snapshot updates availability, lifecycle state and server start atomically', () => {
  resetStore();
  usePlayerStore.getState().setTranslationSnapshot({
    available: false,
    state: 'pending',
    startedAt: '2026-09-11T00:00:00.000Z',
  });
  let state = usePlayerStore.getState();
  assert.equal(state.translationAvailable, false);
  assert.equal(state.translationState, 'pending');
  assert.equal(state.translationStartedAt, '2026-09-11T00:00:00.000Z');

  usePlayerStore.getState().setTranslationSnapshot({ available: true, state: 'ready', startedAt: null });
  state = usePlayerStore.getState();
  assert.equal(state.translationAvailable, true);
  assert.equal(state.translationState, 'ready');
  assert.equal(state.translationStartedAt, null);
});

test('lyric document snapshot applies original metadata and translation lifecycle in one store update', () => {
  resetStore();
  let updates = 0;
  const unsubscribe = usePlayerStore.subscribe(() => { updates += 1; });
  const lyrics = [{ time: 1, endTime: 2, text: 'line' }];

  usePlayerStore.getState().setLyricsDocumentSnapshot({
    lyrics,
    status: 'ready',
    source: 'custom_krc',
    format: 'krc',
    syncMode: 'word',
    offsetMs: 350,
    translationAvailable: false,
    translationState: 'pending',
    translationStartedAt: '2026-09-11T00:00:00.000Z',
  });
  unsubscribe();

  const state = usePlayerStore.getState();
  assert.equal(updates, 1);
  assert.equal(state.lyrics, lyrics);
  assert.equal(state.resolvedLyricSource, 'custom_krc');
  assert.equal(state.lyricFormat, 'krc');
  assert.equal(state.lyricSyncMode, 'word');
  assert.equal(state.lyricOffsetMs, 350);
  assert.equal(state.translationState, 'pending');
  assert.equal(state.translationStartedAt, '2026-09-11T00:00:00.000Z');
});

test('patchSongMetadata updates current song and playlist without creating a ghost queue state', () => {
  resetStore();
  const songs = ['a', 'b'].map(makeSong);
  usePlayerStore.setState({ currentSong: songs[0], playlist: songs });

  usePlayerStore.getState().patchSongMetadata('a', { language: 'en' });

  const state = usePlayerStore.getState();
  assert.equal(state.currentSong.language, 'en');
  assert.equal(state.playlist[0].language, 'en');
  assert.equal(Object.hasOwn(state, 'queue'), false);
});

test('removePlaylistSong seamlessly supports index, string song id, and song object', () => {
  resetStore();
  const songs = ['s1', 's2', 's3', 's4'].map(makeSong);
  usePlayerStore.setState({ playlist: songs, currentSong: songs[0] });

  // 1. 传入字符串 song.id 删除
  assert.equal(usePlayerStore.getState().removePlaylistSong('s2'), true);
  let state = usePlayerStore.getState();
  assert.deepEqual(state.playlist.map((item) => item.id), ['s1', 's3', 's4']);

  // 2. 传入歌曲对象删除
  assert.equal(usePlayerStore.getState().removePlaylistSong({ id: 's4' }), true);
  state = usePlayerStore.getState();
  assert.deepEqual(state.playlist.map((item) => item.id), ['s1', 's3']);

  // 3. 传入索引整数删除
  assert.equal(usePlayerStore.getState().removePlaylistSong(1), true);
  state = usePlayerStore.getState();
  assert.deepEqual(state.playlist.map((item) => item.id), ['s1']);

  // 4. 无效参数安全返回 false
  assert.equal(usePlayerStore.getState().removePlaylistSong('non-existent'), false);
  assert.equal(usePlayerStore.getState().removePlaylistSong(999), false);
  assert.equal(usePlayerStore.getState().removePlaylistSong(null), false);
  assert.equal(usePlayerStore.getState().removePlaylistSong(undefined), false);
});

test('restorePlaylistSong reinserts removed queue track at original index without duplicating', () => {
  resetStore();
  const songs = ['s1', 's2', 's3'].map(makeSong);
  usePlayerStore.setState({ playlist: songs, currentSong: songs[0], isPlaying: true, progress: 12 });

  usePlayerStore.getState().removePlaylistSong(1);
  assert.deepEqual(usePlayerStore.getState().playlist.map((item) => item.id), ['s1', 's3']);

  assert.equal(usePlayerStore.getState().restorePlaylistSong(songs[1], 1), true);
  assert.deepEqual(usePlayerStore.getState().playlist.map((item) => item.id), ['s1', 's2', 's3']);
  assert.equal(usePlayerStore.getState().restorePlaylistSong(songs[1], 1), false);

  // Removing the last track and restoring when currentSong is null recovers playback metadata
  usePlayerStore.setState({ playlist: [songs[0]], currentSong: songs[0], isPlaying: true, progress: 42 });
  usePlayerStore.getState().removePlaylistSong(0);
  assert.equal(usePlayerStore.getState().currentSong, null);
  assert.equal(usePlayerStore.getState().restorePlaylistSong(songs[0], 0, { wasCurrent: true, previousProgress: 42, wasPlaying: false }), true);
  assert.equal(usePlayerStore.getState().currentSong.id, 's1');
  assert.equal(usePlayerStore.getState().progress, 42);
  assert.equal(usePlayerStore.getState().isPlaying, false);
});

test('reorderPlaylist updates store playlist order without affecting current playback identity', () => {
  resetStore();
  const songs = ['a', 'b', 'c', 'd'].map(makeSong);
  usePlayerStore.setState({ playlist: songs, currentSong: songs[0] });

  // 将 'd' (index 3) 移动到 'a' 之后 (index 1) => a, d, b, c
  const changed = usePlayerStore.getState().reorderPlaylist(3, 1);
  assert.equal(changed, true);
  const state = usePlayerStore.getState();
  assert.deepEqual(state.playlist.map((item) => item.id), ['a', 'd', 'b', 'c']);
  assert.equal(state.currentSong.id, 'a');

  // 原地移动返回 false，不更新
  assert.equal(usePlayerStore.getState().reorderPlaylist(1, 1), false);
});

test('tryPlay synchronizes audio.currentTime with store progress before playing when restored', async () => {
  resetStore();
  let playCalled = false;
  const song = makeSong('restore-playable');
  const mockAudio = {
    currentTime: 0,
    duration: 180,
    paused: true,
    pause() { this.paused = true; },
    play: async () => {
      playCalled = true;
    },
  };
  usePlayerStore.setState({
    audioRef: { current: mockAudio },
    currentSong: song,
    playlist: [song],
    progress: 45,
    duration: 180,
    isPlaying: false,
  });

  usePlayerStore.getState().tryPlay();
  assert.equal(mockAudio.currentTime, 45);
  // Wait for promise resolution
  await Promise.resolve();
  assert.equal(playCalled, true);
  assert.equal(usePlayerStore.getState().isPlaying, true);
});

test('tryPlay refuses a currently unavailable song and pauses instead of starting audio', () => {
  resetStore();
  let playCalled = false;
  const mockAudio = {
    currentTime: 0,
    paused: false,
    pause() { this.paused = true; },
    play: async () => { playCalled = true; },
  };
  usePlayerStore.setState({
    audioRef: { current: mockAudio },
    currentSong: { id: 'trk_youtube_bad', source: 'youtube', availability: { status: 'source_disabled' } },
    isPlaying: true,
  });
  usePlayerStore.getState().tryPlay();
  assert.equal(playCalled, false);
  assert.equal(mockAudio.paused, true);
  assert.equal(usePlayerStore.getState().isPlaying, false);
});

test('ordinary sequence, loop, random and single playback work without a continuation provider', async () => {
  resetStore();
  assert.equal(usePlayerStore.getState().randomRoam, undefined);
  assert.equal(usePlayerStore.getState().startRandomRoam, undefined);
  const songs = ['a', 'b'].map(makeSong);
  const audio = { currentTime: 70, play: async () => {}, paused: true };
  usePlayerStore.setState({ playlist: songs, currentSong: songs[1], isPlaying: true, audioRef: { current: audio } });
  usePlayerStore.getState().playNext({ type: 'ended' });
  assert.equal(usePlayerStore.getState().currentSong.id, 'b');
  assert.equal(usePlayerStore.getState().isPlaying, false);
  usePlayerStore.getState().playNext();
  assert.equal(usePlayerStore.getState().currentSong.id, 'a');
  usePlayerStore.setState({ currentSong: songs[1], playMode: 'loop' });
  usePlayerStore.getState().playNext({ type: 'ended' });
  assert.equal(usePlayerStore.getState().currentSong.id, 'a');
  usePlayerStore.setState({ playMode: 'random' });
  usePlayerStore.getState().playNext({ type: 'ended' });
  assert.equal(usePlayerStore.getState().currentSong.id, 'b');
  usePlayerStore.setState({ playMode: 'single' });
  usePlayerStore.getState().playNext({ type: 'ended' });
  await Promise.resolve();
  assert.equal(usePlayerStore.getState().currentSong.id, 'b');
  assert.equal(audio.currentTime, 0);
});

test('restoration establishes new playback ownership generation across sessions', async t => {
  resetStore();
  const { useUIStore } = await import('./useUIStore.js');
  const previous = useUIStore.getState().authSession;
  t.after(() => { useUIStore.setState({ authSession: previous }); usePlayerStore.getState().setQueueContextReady(false); });
  const auth = { authenticated: true, user: { accountId: 'A', role: 'member' }, csrfToken: 'session-A' };
  useUIStore.setState({ authSession: auth });
  usePlayerStore.setState({ currentSong: makeSong('same'), isPlaying: true });
  usePlayerStore.getState().setQueueContextReady(true);
  const generation = usePlayerStore.getState().playbackOwnershipGeneration;
  usePlayerStore.getState().setQueueContextReady(false);
  useUIStore.setState({ authSession: { ...auth, csrfToken: 'session-B' } });
  usePlayerStore.getState().setQueueContextReady(true);
  assert.ok(usePlayerStore.getState().playbackOwnershipGeneration > generation);
  assert.equal(usePlayerStore.persist.getOptions().partialize(usePlayerStore.getState()).playbackOwnershipGeneration, undefined);
});
