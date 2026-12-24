import test from 'node:test';
import assert from 'node:assert/strict';

const storageValues = new Map();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: key => storageValues.get(key) ?? null,
    setItem: (key, value) => storageValues.set(key, String(value)),
    removeItem: key => storageValues.delete(key),
  },
});
Object.defineProperty(globalThis, 'window', {
  configurable: true,
  value: { localStorage: globalThis.localStorage, addEventListener() {}, removeEventListener() {}, dispatchEvent() {} },
});
Object.defineProperty(globalThis, 'document', {
  configurable: true,
  value: {
    documentElement: { classList: { contains: () => false } },
    visibilityState: 'visible',
    addEventListener() {},
    removeEventListener() {},
  },
});
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} });

const { usePlayerStore } = await import('./usePlayerStore.js');
const { applySourceStatus, resetSourceAvailabilityStore, subscribeSourceAvailabilityChanges } = await import('../services/sourceAvailability.js');
const { isPlayableSong } = await import('../utils.js');
const { reconcileUnavailableCurrentSong } = await import('../hooks/useSourceAvailabilitySync.js');

const local = (id) => ({ id: `trk_loc_${id}`, source: 'local', title: `L${id}`, artist: 'A', audio_url: `/l${id}.mp3` });
const yt = (id) => ({ id: `trk_youtube_${id}`, source: 'youtube', title: `Y${id}`, artist: 'B', audio_url: `/y${id}.mp3` });

function setupQueue(songs, currentSong = songs[0]) {
  resetSourceAvailabilityStore();
  const audio = {
    currentTime: 10,
    paused: false,
    pause() { this.paused = true; },
    async play() { this.paused = false; },
  };
  usePlayerStore.setState({
    playlist: songs,
    currentSong,
    isPlaying: true,
    shouldAutoPlay: true,
    playMode: 'loop',
    audioRef: { current: audio },
  });
  return audio;
}

test('disabling the playing source immediately switches to the next playable song and keeps queue membership', () => {
  const [y1] = [yt('1')];
  const l1 = local('1'), l2 = local('2'), y2 = yt('2');
  const audio = setupQueue([y1, l1, l2, y2], y1);
  const unsubscribe = subscribeSourceAvailabilityChanges(reconcileUnavailableCurrentSong);
  try {
    applySourceStatus('youtube', { enabled: false });
    const state = usePlayerStore.getState();
    assert.equal(state.currentSong.id, l1.id, 'switches to next playable song after current position');
    assert.equal(state.isPlaying, true);
    assert.equal(state.playlist.length, 4, 'grey songs stay in queue structure');
    assert.equal(audio.paused, false);
  } finally {
    unsubscribe();
  }
});

test('when no playable song remains after the current one, pauses and preserves queue without wrapping', () => {
  const l1 = local('1'), y1 = yt('1'), y2 = yt('2');
  const audio = setupQueue([l1, y1, y2], y1);
  const unsubscribe = subscribeSourceAvailabilityChanges(reconcileUnavailableCurrentSong);
  try {
    applySourceStatus('youtube', { enabled: false });
    const state = usePlayerStore.getState();
    assert.equal(state.currentSong.id, y1.id, 'current track context is preserved');
    assert.equal(state.isPlaying, false);
    assert.equal(state.shouldAutoPlay, false);
    assert.equal(audio.paused, true);
    assert.equal(state.playlist.length, 3);

    // Paused session does not auto-switch currentSong on later source churn; re-enable restores playability.
    applySourceStatus('youtube', { enabled: true });
    assert.equal(usePlayerStore.getState().isPlaying, false, 're-enable does not surprise-autoplay a paused queue');
    assert.equal(isPlayableSong(y1), true);
  } finally {
    unsubscribe();
  }
});

test('playNext/playPrev skip grey songs and direct click/enqueue/shuffle reject grey songs', () => {
  const l1 = local('1'), y1 = yt('1'), l2 = local('2'), y2 = yt('2');
  setupQueue([l1, l2], l1);
  applySourceStatus('youtube', { enabled: false });
  const store = usePlayerStore.getState();

  assert.equal(usePlayerStore.getState().playSong(y1), false, 'grey song cannot be clicked to play');
  assert.equal(usePlayerStore.getState().playSong(y2, [l1, y1, l2]), false);

  usePlayerStore.getState().playSong(l1, [l1, y1, l2, y2]);
  usePlayerStore.getState().playNext();
  assert.equal(usePlayerStore.getState().currentSong.id, l2.id, 'playNext skips grey y1');
  usePlayerStore.getState().playNext();
  assert.equal(usePlayerStore.getState().currentSong.id, l1.id, 'loop wraps to first playable skipping grey tail');
  usePlayerStore.getState().playNext();
  assert.equal(usePlayerStore.getState().currentSong.id, l2.id);
  usePlayerStore.getState().playPrev();
  assert.equal(usePlayerStore.getState().currentSong.id, l1.id, 'playPrev skips grey songs backwards');

  usePlayerStore.getState().clearPlaylist();
  const enqueued = usePlayerStore.getState().enqueueSongs([y1, l2, y2]);
  assert.equal(enqueued.count, 1);
  assert.deepEqual(usePlayerStore.getState().playlist.map(song => song.id), [l2.id], 'enqueue drops grey tracks');
  assert.equal(usePlayerStore.getState().currentSong.id, l2.id);

  assert.equal(usePlayerStore.getState().playShuffled([y1, y2]), false, 'shuffle with only grey songs is rejected');
  assert.equal(store.playSong, usePlayerStore.getState().playSong);
});

test('togglePlay on a paused disabled-source current song advances to playable song or refuses', () => {
  const y1 = yt('1'), l1 = local('1');
  const audio = setupQueue([y1, l1], y1);
  applySourceStatus('youtube', { enabled: false });
  // Simulate paused state after source disabled with no auto switch (e.g. switched while backgrounded).
  usePlayerStore.setState({ currentSong: y1, isPlaying: false, shouldAutoPlay: false });
  audio.paused = true;
  usePlayerStore.getState().togglePlay();
  assert.equal(usePlayerStore.getState().currentSong.id, l1.id, 'pressing play starts next playable instead of grey current');
});

test('persist merge restores grey currentSong by stream reference so refresh does not drop queue context', () => {
  const y1 = yt('persist1');
  y1.availability = { status: 'source_disabled', reason: 'SOURCE_DISABLED' };
  const merge = usePlayerStore.persist?.getOptions?.().merge;
  assert.equal(typeof merge, 'function');
  const merged = merge({ currentSong: y1, playlist: [y1], volume: 0.5 }, { currentSong: null, playlist: [] });
  assert.equal(merged.currentSong.id, y1.id, 'grey persisted currentSong is kept by hasStreamReference');
  assert.equal(merged.playlist.length, 1);
});

test('playPrev on grey current with no playable song before it pauses instead of jumping forward', () => {
  const y1 = yt('prev1'), l1 = local('prev2');
  setupQueue([y1, l1], y1);
  applySourceStatus('youtube', { enabled: false });
  usePlayerStore.setState({ currentSong: y1, isPlaying: true, shouldAutoPlay: true });
  usePlayerStore.getState().playPrev();
  const state = usePlayerStore.getState();
  assert.equal(state.currentSong.id, y1.id, 'does not skip forward to later playable song');
  assert.equal(state.isPlaying, false);
});

test('natural queue end on sequence without continuation resets progress and currentTime', () => {
  const l1 = local('end1');
  const audio = setupQueue([l1], l1);
  usePlayerStore.setState({ playMode: 'sequence', progress: 12 });
  audio.currentTime = 12;
  usePlayerStore.getState().playNext({ type: 'ended', stopPropagation() {} });
  assert.equal(usePlayerStore.getState().isPlaying, false);
  assert.equal(usePlayerStore.getState().progress, 0);
  assert.equal(audio.currentTime, 0);
});

test('appendQueueContinuation skips grey head, does not consume resume on all-grey batch, and plays first playable', () => {
  const l1 = local('cont1');
  setupQueue([l1], l1);
  applySourceStatus('youtube', { enabled: false });
  usePlayerStore.setState({ playMode: 'sequence', isPlaying: false, shouldAutoPlay: false });

  const unregister = usePlayerStore.getState().registerQueueContinuation({ onQueueEnd: () => true });
  try {
    // prepare() 让 continuation.canResume() 为 true（模拟自动续播待恢复窗口）。
    usePlayerStore.getState().setQueueSequence();
    const greyA = yt('contGreyA'), greyB = yt('contGreyB');
    const allGrey = usePlayerStore.getState().appendQueueContinuation([greyA, greyB], { resume: true });
    assert.equal(allGrey.added.length, 2, 'grey tracks may still be appended to queue structure');
    assert.equal(usePlayerStore.getState().currentSong.id, l1.id, 'all-grey continuation does not replace currentSong');

    const l2 = local('cont2');
    usePlayerStore.getState().appendQueueContinuation([greyA], { resume: true });
    // 若上一批消费了 continuation，下面这次带可播歌的 resume 就不会自动恢复播放。
    usePlayerStore.getState().appendQueueContinuation([l2], { resume: true });
    assert.equal(usePlayerStore.getState().currentSong.id, l2.id, 'unconsumed continuation resumes on first playable song');
  } finally {
    unregister();
  }
});
