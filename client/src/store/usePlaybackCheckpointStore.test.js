import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createPlaybackCheckpointStore,
  isRemoteCheckpointActionable,
} from './usePlaybackCheckpointStore.js';

function createMemoryStorage() {
  const data = new Map();
  return {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => data.set(k, String(v)),
    removeItem: (k) => data.delete(k),
  };
}

function createDeferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

test('write throttling deduplicates identical checkpoints and supports forced manual sync', async () => {
  const storage = createMemoryStorage();
  const puts = [];
  const toasts = [];
  const player = {
    currentSong: { id: 'song_1', title: 'Song 1', audio_url: '/s1.mp3' },
    playlist: [{ id: 'song_1', title: 'Song 1', audio_url: '/s1.mp3' }],
    progress: 35,
    audioRef: { current: { currentTime: 35 } },
  };
  const store = createPlaybackCheckpointStore({
    storage,
    navigatorLike: { userAgent: 'Chrome/120' },
    getPlayerState: () => player,
    getAuthSession: () => ({ authenticated: true, csrfToken: 'tok', user: { accountId: 'accA' } }),
    putImpl: async (payload, opts) => {
      puts.push({ payload, opts });
      return { ...payload, revision: puts.length, updatedAt: Date.now() };
    },
    notify: (msg) => toasts.push(msg),
  });

  store.getState().setSubject('accA');
  assert.equal(await store.getState().syncCurrentPlayback({ silent: true }), true);
  assert.equal(puts.length, 1);

  // Same track/second/queue -> skipped without calling PUT
  assert.equal(await store.getState().syncCurrentPlayback({ silent: true }), false);
  assert.equal(puts.length, 1);

  // Explicit force sync -> writes again and shows toast
  assert.equal(await store.getState().syncCurrentPlayback({ force: true, silent: false }), true);
  assert.equal(puts.length, 2);
  assert.equal(toasts.length, 1);
});

test('account switch clears remote checkpoint summary and prevents cross-account leakage', () => {
  const storage = createMemoryStorage();
  const store = createPlaybackCheckpointStore({ storage });

  store.getState().setSubject('accA');
  store.getState().ingestSyncSummary({
    revision: 3,
    trackId: 't1',
    positionSec: 50,
    deviceId: 'android-pixel',
    deviceLabel: 'Pixel 9',
  });
  assert.equal(
    isRemoteCheckpointActionable(store.getState().remoteSummary, {
      localDeviceId: store.getState().localDeviceId,
      dismissedRevision: store.getState().dismissedRevision,
    }),
    true,
  );

  // Dismissing hides the same revision
  store.getState().dismissRemoteSummary();
  assert.equal(
    isRemoteCheckpointActionable(store.getState().remoteSummary, {
      localDeviceId: store.getState().localDeviceId,
      dismissedRevision: store.getState().dismissedRevision,
    }),
    false,
  );

  // Switching account clears summary immediately
  store.getState().setSubject('accB');
  assert.equal(store.getState().remoteSummary, null);
  assert.equal(store.getState().dismissedRevision, null);
});

test('restoreRemoteCheckpoint skips unavailable tracks, suppresses pause auto-sync while pendingSeek is unconsumed, and does not auto-play over active playback', async () => {
  const storage = createMemoryStorage();
  const toasts = [];
  const calls = [];
  const puts = [];
  const player = {
    isPlaying: true,
    currentSong: { id: 'local_playing', audio_url: '/local.mp3' },
    playlist: [{ id: 'local_playing', audio_url: '/local.mp3' }],
    progress: 12,
    audioRef: { current: { pause: () => calls.push('pause'), currentTime: 12 } },
    setPlaylist: (list) => { player.playlist = list; calls.push(`playlist:${list.map((s) => s.id).join(',')}`); },
    setCurrentSong: (song) => { player.currentSong = song; calls.push(`song:${song.id}`); },
    setProgress: (sec) => { player.progress = sec; calls.push(`progress:${sec}`); },
    setIsPlaying: (v) => { player.isPlaying = v; calls.push(`playing:${v}`); },
    setShouldAutoPlay: (v) => calls.push(`autoplay:${v}`),
    playSong: (song) => calls.push(`playSong:${song.id}`),
  };

  const store = createPlaybackCheckpointStore({
    storage,
    getPlayerState: () => player,
    getAuthSession: () => ({ authenticated: true, csrfToken: 'tok', user: { accountId: 'accA' } }),
    putImpl: async (payload) => { puts.push(payload); return { ...payload, revision: 6 }; },
    fetchImpl: async () => ({
      trackId: 'remote_ok',
      positionSec: 72,
      queueIndex: 0,
      revision: 5,
      deviceId: 'android-1',
      track: { id: 'remote_ok', title: 'OK', audio_url: '/ok.mp3', availability: { status: 'available' } },
      queueTracks: [
        { id: 'remote_ok', title: 'OK', audio_url: '/ok.mp3', availability: { status: 'available' } },
        { id: 'remote_dead', title: 'Dead', audio_url: '/dead.mp3', availability: { status: 'unavailable' } },
      ],
      unavailableTrackIds: ['remote_dead'],
    }),
    notify: (msg) => toasts.push(msg),
  });

  store.getState().setSubject('accA');
  const res = await store.getState().restoreRemoteCheckpoint();
  assert.equal(res.restored, true);
  assert.equal(res.trackId, 'remote_ok');
  assert.equal(res.positionSec, 72);
  assert.equal(res.skippedCount, 1);
  assert.ok(calls.includes('playlist:remote_ok'));
  assert.ok(calls.includes('song:remote_ok'));
  assert.ok(calls.includes('progress:72'));
  assert.ok(calls.includes('playing:false'));

  // Async pause event firing before pendingSeek is consumed must NOT PUT stale currentTime
  assert.equal(await store.getState().syncCurrentPlayback({ silent: true }), false);
  assert.equal(puts.length, 0);

  assert.equal(store.getState().consumePendingSeek('remote_ok'), 72);
  assert.equal(store.getState().dismissedRevision, 5);
  assert.equal(toasts.length, 1);
});

test('in-flight PUT and GET ignore stale responses after logout or re-login generation change', async () => {
  const storage = createMemoryStorage();
  const putDeferred = createDeferred();
  const getDeferred = createDeferred();
  const toasts = [];
  const playerMutations = [];
  let currentAuth = { authenticated: true, csrfToken: 'tokA', user: { accountId: 'accA' } };

  const store = createPlaybackCheckpointStore({
    storage,
    getPlayerState: () => ({
      currentSong: { id: 'song_a', audio_url: '/a.mp3' },
      playlist: [{ id: 'song_a', audio_url: '/a.mp3' }],
      progress: 20,
      audioRef: { current: { currentTime: 20 } },
      setPlaylist: () => playerMutations.push('setPlaylist'),
      setCurrentSong: () => playerMutations.push('setCurrentSong'),
      playSong: () => playerMutations.push('playSong'),
    }),
    getAuthSession: () => currentAuth,
    putImpl: () => putDeferred.promise,
    fetchImpl: () => getDeferred.promise,
    notify: (msg) => toasts.push(msg),
  });

  // 1. Logout during in-flight PUT must not write back remoteSummary/fingerprint/toast
  store.getState().setSubject('accA');
  const putPromise = store.getState().syncCurrentPlayback({ silent: false });
  assert.equal(store.getState().syncing, true);

  currentAuth = { authenticated: false, csrfToken: '', user: null };
  store.getState().setSubject(null);
  assert.equal(store.getState().syncing, false);

  putDeferred.resolve({ trackId: 'song_a', revision: 9, updatedAt: Date.now() });
  assert.equal(await putPromise, false);
  assert.equal(store.getState().remoteSummary, null);
  assert.equal(store.getState().lastSyncedFingerprint, '');
  assert.equal(toasts.length, 0);

  // 2. Logout and re-login as same account during in-flight GET must not restore stale checkpoint
  currentAuth = { authenticated: true, csrfToken: 'tokA2', user: { accountId: 'accA' } };
  store.getState().setSubject('accA');
  const getPromise = store.getState().restoreRemoteCheckpoint();
  assert.equal(store.getState().restoring, true);

  store.getState().setSubject(null);
  store.getState().setSubject('accA'); // same subject, new generation!
  assert.equal(store.getState().restoring, false);

  getDeferred.resolve({
    trackId: 'song_stale',
    positionSec: 55,
    queueIndex: 0,
    revision: 12,
    track: { id: 'song_stale', title: 'Stale', audio_url: '/stale.mp3' },
    queueTracks: [{ id: 'song_stale', title: 'Stale', audio_url: '/stale.mp3' }],
    unavailableTrackIds: [],
  });
  assert.deepEqual(await getPromise, { restored: false });
  assert.equal(playerMutations.length, 0);
  assert.equal(store.getState().pendingSeek, null);
  assert.equal(store.getState().dismissedRevision, null);
  assert.equal(toasts.length, 0);
});
