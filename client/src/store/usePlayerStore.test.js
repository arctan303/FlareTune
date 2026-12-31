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
    currentIndex: -1,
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
  player.playSong(song, [song], { origin, forceRestart: true });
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

test('restorePlaylistSong reinserts removed queue track at original index and allows duplicates', () => {
  resetStore();
  const songs = ['s1', 's2', 's3'].map(makeSong);
  usePlayerStore.setState({ playlist: songs, currentSong: songs[0], isPlaying: true, progress: 12, currentIndex: 0 });

  usePlayerStore.getState().removePlaylistSong(1);
  assert.deepEqual(usePlayerStore.getState().playlist.map((item) => item.id), ['s1', 's3']);

  assert.equal(usePlayerStore.getState().restorePlaylistSong(songs[1], 1), true);
  assert.deepEqual(usePlayerStore.getState().playlist.map((item) => item.id), ['s1', 's2', 's3']);
  // Restoring again inserts another copy rather than being blocked by an id uniqueness check.
  assert.equal(usePlayerStore.getState().restorePlaylistSong(songs[1], 1), true);
  assert.deepEqual(usePlayerStore.getState().playlist.map((item) => item.id), ['s1', 's2', 's2', 's3']);

  // Removing the last track and restoring when currentSong is null recovers playback metadata
  usePlayerStore.setState({ playlist: [songs[0]], currentSong: songs[0], isPlaying: true, progress: 42 });
  usePlayerStore.getState().removePlaylistSong(0);
  assert.equal(usePlayerStore.getState().currentSong, null);
  assert.equal(usePlayerStore.getState().restorePlaylistSong(songs[0], 0, { wasCurrent: true, previousProgress: 42, wasPlaying: false }), true);
  assert.equal(usePlayerStore.getState().currentSong.id, 's1');
  assert.equal(usePlayerStore.getState().progress, 42);
  assert.equal(usePlayerStore.getState().isPlaying, false);
});

test('undo restoring a non-current duplicate keeps the active occurrence and currentIndex consistent', () => {
  resetStore();
  const a1 = makeSong('a');
  const b = makeSong('b');
  const a2 = makeSong('a');
  a1.title = 'copy-0';
  a2.title = 'copy-2';
  const player = usePlayerStore.getState();

  // Play second copy at index 2.
  player.playSong(a2, [a1, b, a2], { queueIndex: 2 });
  usePlayerStore.setState({ progress: 27, isPlaying: true });
  assert.equal(usePlayerStore.getState().currentIndex, 2);

  // Remove the non-current a1 at index 0, then undo: a2 must stay current at index 2.
  assert.equal(usePlayerStore.getState().removePlaylistSong(0), true);
  assert.equal(usePlayerStore.getState().currentIndex, 1);
  assert.equal(usePlayerStore.getState().restorePlaylistSong(a1, 0), true);
  let state = usePlayerStore.getState();
  assert.deepEqual(state.playlist.map((item) => item.id), ['a', 'b', 'a']);
  assert.equal(state.playlist[0], a1);
  assert.equal(state.currentSong.id, 'a');
  assert.equal(state.currentIndex, 2);
  assert.equal(state.playlist[state.currentIndex]?.id, state.currentSong.id);
  assert.equal(state.progress, 27);
  assert.equal(state.isPlaying, true);

  // Inserting a duplicate AT the current index also shifts currentIndex by +1 to stay on the same item.
  const beforeCurrent = state.currentSong;
  assert.equal(state.restorePlaylistSong(a1, 2), true);
  state = usePlayerStore.getState();
  assert.equal(state.currentIndex, 3);
  assert.equal(state.playlist[state.currentIndex]?.id, 'a');
  assert.equal(state.currentSong, beforeCurrent);

  // Inserting a duplicate AFTER the current item leaves currentIndex unchanged.
  assert.equal(state.restorePlaylistSong(b, state.currentIndex + 1), true);
  state = usePlayerStore.getState();
  assert.equal(state.currentIndex, 3);
  assert.equal(state.currentSong, beforeCurrent);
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

test('A1 playSong replaces queue and tracks exact clicked index when list has duplicate ids', () => {
  resetStore();
  const a1 = makeSong('a');
  const b = makeSong('b');
  const a2 = makeSong('a');
  const c = makeSong('c');
  const list = [a1, b, a2, c];
  const player = usePlayerStore.getState();

  assert.equal(player.playSong(a2, list, { collectionKey: 'playlist:p1' }), true);
  let state = usePlayerStore.getState();
  assert.deepEqual(state.playlist, list);
  assert.equal(state.currentIndex, 2);
  assert.equal(state.currentSong.id, 'a');
  assert.equal(state.playbackCollectionKey, 'playlist:p1');

  player.playNext();
  state = usePlayerStore.getState();
  assert.equal(state.currentIndex, 3);
  assert.equal(state.currentSong.id, 'c');

  player.playPrev();
  state = usePlayerStore.getState();
  assert.equal(state.currentIndex, 2);
  assert.equal(state.currentSong.id, 'a');
});

test('A3 insertAndPlay inserts duplicate and current-song copies after current without interrupting playback', () => {
  resetStore();
  const a1 = makeSong('a');
  const b = makeSong('b');
  const a2 = makeSong('a');
  const c = makeSong('c');
  const targetCopy = makeSong('b');
  const player = usePlayerStore.getState();
  player.playSong(a1, [a1, b, a2, c], { collectionKey: 'playlist:p1' });
  usePlayerStore.setState({ progress: 33, currentTime: 33 });

  // Target already in queue: insert a copy after current position, keep everything else untouched.
  assert.equal(player.insertAndPlay(targetCopy), true);
  let state = usePlayerStore.getState();
  assert.deepEqual(state.playlist.map((item) => item.id), ['a', 'b', 'b', 'a', 'c']);
  assert.equal(state.playlist[1], targetCopy);
  assert.equal(state.playlist[0], a1);
  assert.equal(state.playlist[2], b);
  assert.equal(state.playlist[3], a2);
  assert.equal(state.playlist[4], c);
  assert.equal(state.currentSong.id, 'a');
  assert.equal(state.currentIndex, 0);
  assert.equal(state.isPlaying, true);
  assert.equal(state.progress, 33);
  assert.equal(state.playbackCollectionKey, 'playlist:p1');

  // A3 on the current song itself queues another listen right after current (no noop).
  const secondCurrent = makeSong('a');
  assert.equal(player.insertAndPlay(secondCurrent), true);
  state = usePlayerStore.getState();
  assert.deepEqual(state.playlist.map((item) => item.id), ['a', 'a', 'b', 'b', 'a', 'c']);
  assert.equal(state.playlist[1], secondCurrent);
  assert.equal(state.currentSong, a1);
  assert.equal(state.currentIndex, 0);
  assert.equal(state.isPlaying, true);

  // With duplicate current-song ids, insertion anchors after the ACTIVE occurrence (index 2).
  assert.equal(player.playSong(a2, [a1, b, a2, c], { queueIndex: 2, skipHistorySnapshot: true }), true);
  state = usePlayerStore.getState();
  assert.equal(state.currentIndex, 2);
  const extra = makeSong('extra');
  assert.equal(player.insertAndPlay(extra), true);
  state = usePlayerStore.getState();
  assert.deepEqual(state.playlist.map((item) => item.id), ['a', 'b', 'a', 'extra', 'c']);
  assert.equal(state.playlist[3], extra);
  assert.equal(state.currentIndex, 2);
  assert.equal(state.currentSong, a2);
  assert.equal(state.isPlaying, true);
});

test('A3 insertAndPlay on an empty queue starts playing the target immediately', () => {
  resetStore();
  const target = makeSong('idle-a3');
  const player = usePlayerStore.getState();
  assert.equal(player.insertAndPlay(target), true);
  const state = usePlayerStore.getState();
  assert.deepEqual(state.playlist.map((item) => item.id), ['idle-a3']);
  assert.equal(state.currentSong.id, 'idle-a3');
  assert.equal(state.currentIndex, 0);
  assert.equal(state.isPlaying, true);
});

test('A3 insertAndPlay does not switch current song or leak progress on grey or out-of-queue current song', () => {
  resetStore();
  const grey = {
    ...makeSong('grey'),
    source: 'youtube',
    availability: { status: 'source_disabled', reason: 'SOURCE_DISABLED' },
  };
  const b = makeSong('b');
  const x = makeSong('x');
  const player = usePlayerStore.getState();

  // 1. Grey current song in non-empty queue: insert only, never play target or move progress.
  usePlayerStore.setState({
    playlist: [grey, b], currentSong: grey, currentIndex: 0,
    isPlaying: false, shouldAutoPlay: false, progress: 42, currentTime: 42, audioRef: null,
  });
  assert.equal(player.insertAndPlay(x), true);
  let state = usePlayerStore.getState();
  assert.deepEqual(state.playlist.map((item) => item.id), ['grey', 'x', 'b']);
  assert.equal(state.currentSong, grey);
  assert.equal(state.currentIndex, 0);
  assert.equal(state.isPlaying, false);
  assert.equal(state.progress, 42);

  // 2. Null currentSong but non-empty queue: insert at front, do not autoplay.
  usePlayerStore.setState({ playlist: [b], currentSong: null, currentIndex: -1, progress: 42, isPlaying: false });
  assert.equal(player.insertAndPlay(x), true);
  state = usePlayerStore.getState();
  assert.deepEqual(state.playlist.map((item) => item.id), ['x', 'b']);
  assert.equal(state.currentSong, null);
  assert.equal(state.currentIndex, -1);
  assert.equal(state.isPlaying, false);
  assert.equal(state.progress, 42);

  // 3. currentSong c is not in [a, b]: do not splice c into queue or switch to x.
  const a = makeSong('a');
  const c = makeSong('c');
  usePlayerStore.setState({
    playlist: [a, b], currentSong: c, currentIndex: -1,
    isPlaying: true, shouldAutoPlay: true, progress: 42, currentTime: 42,
  });
  assert.equal(player.insertAndPlay(x), true);
  state = usePlayerStore.getState();
  assert.deepEqual(state.playlist.map((item) => item.id), ['x', 'a', 'b']);
  assert.equal(state.playlist.filter((item) => item.id === 'x').length, 1);
  assert.equal(state.playlist.includes(c), false);
  assert.equal(state.currentSong, c);
  assert.equal(state.currentIndex, -1);
  assert.equal(state.isPlaying, true);
  assert.equal(state.progress, 42);
});

test('A1 playSong maps raw queueIndex through filtered unplayable items to exact duplicate occurrence', () => {
  resetStore();
  const ghost = { id: 'ghost', title: 'ghost-without-stream' };
  const a1 = makeSong('a');
  const a2 = makeSong('a');
  a1.title = 'first-a';
  a2.title = 'second-a';
  const list = [ghost, a1, a2];
  const player = usePlayerStore.getState();

  assert.equal(player.playSong(a1, list, { queueIndex: 1 }), true);
  let state = usePlayerStore.getState();
  assert.deepEqual(state.playlist.map((item) => item.title), ['first-a', 'second-a']);
  assert.equal(state.currentIndex, 0);
  assert.equal(state.currentSong.title, 'first-a');
  assert.equal(state.playlist[state.currentIndex], a1);

  assert.equal(player.playSong(a2, list, { queueIndex: 2 }), true);
  state = usePlayerStore.getState();
  assert.equal(state.currentIndex, 1);
  assert.equal(state.currentSong.title, 'second-a');

  // Same object reference repeated in the original list: raw queueIndex disambiguates occurrences.
  const sharedList = [ghost, a1, a1];
  assert.equal(player.playSong(a1, sharedList, { queueIndex: 2 }), true);
  state = usePlayerStore.getState();
  assert.equal(state.currentIndex, 1);

  // Incompatible raw queueIndex pointing to another song falls back to target lookup, never wrong id.
  const b = makeSong('b');
  assert.equal(player.playSong(a1, [a1, b, a2], { queueIndex: 1 }), true);
  state = usePlayerStore.getState();
  assert.equal(state.currentSong.id, 'a');
  assert.ok(state.playlist[state.currentIndex]?.id === 'a');
});

test('A2 playSingleAsNext inserts a new copy after current and plays exactly that copy without losing queue items', () => {
  resetStore();
  const a = makeSong('a');
  const oldX = makeSong('x');
  const c = makeSong('c');
  const newX = makeSong('x');
  const player = usePlayerStore.getState();
  player.playSong(a, [a, oldX, c], { collectionKey: 'album:1' });

  assert.equal(player.playSingleAsNext(newX), true);
  let state = usePlayerStore.getState();
  assert.deepEqual(state.playlist.map((item) => item.id), ['a', 'x', 'x', 'c']);
  assert.equal(state.playlist[1], newX);
  assert.equal(state.playlist[2], oldX);
  assert.equal(state.currentIndex, 1);
  assert.equal(state.currentSong.id, 'x');
  assert.equal(state.isPlaying, true);
  assert.equal(state.playbackCollectionKey, null);

  // Transport navigation uses currentIndex rather than the first matching id:
  // next goes to the OLD 'x' copy at index 2 (not confused with index 1), prev returns to 1.
  player.playNext();
  state = usePlayerStore.getState();
  assert.equal(state.currentIndex, 2);
  assert.equal(state.currentSong.id, 'x');
  player.playNext();
  state = usePlayerStore.getState();
  assert.equal(state.currentIndex, 3);
  assert.equal(state.currentSong.id, 'c');
  player.playPrev();
  state = usePlayerStore.getState();
  assert.equal(state.currentIndex, 2);
  assert.equal(state.currentSong.id, 'x');
  player.playPrev();
  state = usePlayerStore.getState();
  assert.equal(state.currentIndex, 1);
  assert.equal(state.playlist[state.currentIndex], newX);

  // A2 with target already before current also preserves order and original occurrences.
  player.playSingleAsNext(a);
  state = usePlayerStore.getState();
  assert.deepEqual(state.playlist.map((item) => item.id), ['a', 'x', 'a', 'x', 'c']);
  assert.equal(state.currentIndex, 2);
  assert.equal(state.playlist[2], a);
  player.playPrev();
  state = usePlayerStore.getState();
  assert.equal(state.currentIndex, 1);
  assert.equal(state.currentSong.id, 'x');
});

test('A2 playSingleAsNext toggles play/pause on the active occurrence without inserting a duplicate copy', () => {
  resetStore();
  const a1 = makeSong('a');
  const b = makeSong('b');
  const a2 = makeSong('a');
  const player = usePlayerStore.getState();
  player.playSong(a2, [a1, b, a2], { queueIndex: 2 });
  assert.equal(usePlayerStore.getState().currentIndex, 2);
  assert.equal(usePlayerStore.getState().isPlaying, true);

  player.playSingleAsNext(makeSong('a'));
  let state = usePlayerStore.getState();
  assert.deepEqual(state.playlist.map((item) => item.id), ['a', 'b', 'a']);
  assert.equal(state.currentIndex, 2);
  assert.equal(state.isPlaying, false);

  player.playSingleAsNext(makeSong('a'));
  state = usePlayerStore.getState();
  assert.deepEqual(state.playlist.map((item) => item.id), ['a', 'b', 'a']);
  assert.equal(state.currentIndex, 2);
  assert.equal(state.isPlaying, true);
});

test('A1 playSong toggles play/pause on same collection context and replaces queue on cross-collection context', () => {
  resetStore();
  const a = makeSong('a');
  const b = makeSong('b');
  const c = makeSong('c');
  const player = usePlayerStore.getState();

  player.playSong(a, [a, b], { collectionKey: 'album:1' });
  assert.equal(usePlayerStore.getState().isPlaying, true);
  assert.equal(usePlayerStore.getState().currentIndex, 0);

  // Same collection & same active index: toggle pause instead of restarting
  player.playSong(a, [a, b], { collectionKey: 'album:1' });
  assert.equal(usePlayerStore.getState().isPlaying, false);
  assert.equal(usePlayerStore.getState().playbackCollectionKey, 'album:1');

  // Different collectionKey with identical track sequence MUST replace & update collectionKey, not toggle
  player.playSong(a, [a, b], { collectionKey: 'playlist:9' });
  assert.equal(usePlayerStore.getState().playbackCollectionKey, 'playlist:9');
  assert.equal(usePlayerStore.getState().isPlaying, true);
  assert.equal(usePlayerStore.getState().currentIndex, 0);

  // Same collection & same active index again: resume playing
  player.playSong(a, [a, b], { collectionKey: 'album:1' });
  assert.equal(usePlayerStore.getState().isPlaying, true);

  // Cross-collection containing the same track id: replace queue
  player.playSong(a, [c, a], { collectionKey: 'playlist:2' });
  const state = usePlayerStore.getState();
  assert.deepEqual(state.playlist.map((item) => item.id), ['c', 'a']);
  assert.equal(state.currentIndex, 1);
  assert.equal(state.playbackCollectionKey, 'playlist:2');
  assert.equal(state.isPlaying, true);
});

test('A2 playSingleAsNext on an empty queue starts playing the target', () => {
  resetStore();
  const song = makeSong('first-a2');
  assert.equal(usePlayerStore.getState().playSingleAsNext(song), true);
  const state = usePlayerStore.getState();
  assert.deepEqual(state.playlist.map((item) => item.id), ['first-a2']);
  assert.equal(state.currentIndex, 0);
  assert.equal(state.isPlaying, true);
});

test('enqueueSongs appends duplicate ids and even the current song without noop', () => {
  resetStore();
  const a = makeSong('a');
  const b = makeSong('b');
  const player = usePlayerStore.getState();
  player.playSong(a, [a, b]);

  const result = player.enqueueSongs([b, a, makeSong('b')]);
  assert.deepEqual(result, { action: 'append', count: 3 });
  const state = usePlayerStore.getState();
  assert.deepEqual(state.playlist.map((item) => item.id), ['a', 'b', 'b', 'a', 'b']);
  assert.equal(state.currentSong.id, 'a');
  assert.equal(state.currentIndex, 0);
  assert.equal(state.isPlaying, true);

  player.playNext();
  assert.equal(usePlayerStore.getState().currentIndex, 1);
  assert.equal(usePlayerStore.getState().currentSong.id, 'b');
});

test('removePlaylistSong distinguishes duplicate-id occurrences by index and maintains currentIndex', () => {
  resetStore();
  const a1 = makeSong('a');
  const b = makeSong('b');
  const a2 = makeSong('a');
  const player = usePlayerStore.getState();
  player.playSong(a2, [a1, b, a2], { queueIndex: 2 });

  // Removing the other 'a' occurrence before current must not switch the current song.
  assert.equal(player.removePlaylistSong(0), true);
  let state = usePlayerStore.getState();
  assert.equal(state.playlist.length, 2);
  assert.equal(state.playlist[1], a2);
  assert.equal(state.currentIndex, 1);
  assert.equal(state.currentSong.id, 'a');
  assert.equal(state.isPlaying, true);

  // Removing current index advances to the next item and records its index.
  assert.equal(player.removePlaylistSong(1), true);
  state = usePlayerStore.getState();
  assert.equal(state.playlist.length, 1);
  assert.equal(state.currentIndex, 0);
  assert.equal(state.currentSong.id, 'b');
});

test('reorderPlaylist keeps currentIndex attached to the moved current occurrence among duplicates', () => {
  resetStore();
  const a1 = makeSong('a');
  const b = makeSong('b');
  const c = makeSong('c');
  const a2 = makeSong('a');
  const player = usePlayerStore.getState();
  player.playSong(a2, [a1, b, c, a2], { queueIndex: 3 });

  assert.equal(player.reorderPlaylist(0, 2), true); // [b, c, a1, a2]
  let state = usePlayerStore.getState();
  assert.deepEqual(state.playlist.map((item) => item.id), ['b', 'c', 'a', 'a']);
  assert.equal(state.currentIndex, 3);

  assert.equal(player.reorderPlaylist(3, 0), true); // current a2 moves to 0
  state = usePlayerStore.getState();
  assert.equal(state.currentIndex, 0);
  assert.equal(state.playlist[0], a2);
});

test('persisted currentIndex is restored when valid and ignored when mismatched', () => {
  resetStore();
  const merge = usePlayerStore.persist.getOptions().merge;
  const a1 = makeSong('a');
  const b = makeSong('b');
  const a2 = makeSong('a');
  const persisted = { currentSong: a2, playlist: [a1, b, a2], currentIndex: 2, volume: 0.5, playMode: 'loop' };
  const merged = merge(persisted, usePlayerStore.getState());
  assert.equal(merged.currentIndex, 2);
  assert.equal(merged.playlist.length, 3);

  const legacy = merge({ currentSong: b, playlist: [a1, b, a2] }, usePlayerStore.getState());
  assert.equal(legacy.currentIndex, 1);
});
