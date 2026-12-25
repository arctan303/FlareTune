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

function createManualTimers() {
  let nextId = 1;
  const pending = new Map();
  return {
    pending,
    scheduleTimer: (fn, ms) => {
      const id = nextId++;
      pending.set(id, { fn, ms });
      return id;
    },
    clearTimer: (id) => {
      pending.delete(id);
    },
    flushAll: async () => {
      const entries = [...pending.entries()];
      pending.clear();
      for (const [, entry] of entries) {
        await entry.fn();
      }
    },
  };
}

function createMockPlayer(overrides = {}) {
  const calls = [];
  const player = {
    isPlaying: false,
    queueContextReady: true,
    currentSong: null,
    playlist: [],
    progress: 0,
    audioRef: { current: { pause: () => calls.push('pause'), currentTime: 0 } },
    setPlaylist: (list) => { player.playlist = list; calls.push(`playlist:${list.map((s) => s.id).join(',')}`); },
    setCurrentSong: (song) => { player.currentSong = song; calls.push(`song:${song?.id || 'null'}`); },
    setProgress: (sec) => { player.progress = sec; calls.push(`progress:${sec}`); },
    setIsPlaying: (v) => { player.isPlaying = v; calls.push(`playing:${v}`); },
    setShouldAutoPlay: (v) => calls.push(`autoplay:${v}`),
    playSong: (song) => calls.push(`playSong:${song?.id || 'null'}`),
    ...overrides,
  };
  return { player, calls };
}

test('entry/refresh silently auto-syncs a different remote track paused at 0:00 and sets source label', async () => {
  const storage = createMemoryStorage();
  const { player, calls } = createMockPlayer({
    currentSong: { id: 'local_old', title: 'Local Old', audio_url: '/old.mp3' },
    playlist: [{ id: 'local_old', title: 'Local Old', audio_url: '/old.mp3' }],
    progress: 68,
    audioRef: { current: { pause: () => calls.push('pause'), currentTime: 68 } },
  });
  let fetchCount = 0;

  const store = createPlaybackCheckpointStore({
    storage,
    getPlayerState: () => player,
    getAuthSession: () => ({ authenticated: true, csrfToken: 'tok', user: { accountId: 'accA' } }),
    fetchImpl: async () => {
      fetchCount += 1;
      return {
        trackId: 'remote_new',
        positionSec: 95,
        queueIndex: 1,
        revision: 7,
        deviceId: 'android-pixel',
        deviceLabel: 'Android',
        track: { id: 'remote_new', title: 'Remote New', audio_url: '/new.mp3', availability: { status: 'available' } },
        queueTracks: [
          { id: 'remote_prev', title: 'Prev', audio_url: '/prev.mp3', availability: { status: 'available' } },
          { id: 'remote_new', title: 'Remote New', audio_url: '/new.mp3', availability: { status: 'available' } },
        ],
        unavailableTrackIds: [],
      };
    },
  });

  store.getState().setSubject('accA');
  const res = await store.getState().ingestSyncSummary({
    revision: 7,
    trackId: 'remote_new',
    positionSec: 95,
    deviceId: 'android-pixel',
    deviceLabel: 'Android',
  });

  assert.equal(res.restored, true);
  assert.equal(res.trackId, 'remote_new');
  assert.equal(res.preservedLocalProgress, false);
  assert.equal(res.positionSec, 0);
  assert.equal(fetchCount, 1);
  assert.equal(player.isPlaying, false);
  assert.equal(player.currentSong.id, 'remote_new');
  assert.equal(player.progress, 0);
  assert.equal(player.audioRef.current.currentTime, 0);
  assert.deepEqual(player.playlist.map((s) => s.id), ['remote_prev', 'remote_new']);
  assert.ok(!calls.some((c) => c.startsWith('playSong:')));
  assert.ok(calls.includes('autoplay:false'));
  assert.ok(calls.includes('playing:false'));
  assert.equal(store.getState().syncedSourceLabel, 'Android');
  assert.equal(store.getState().appliedCheckpoint.revision, 7);
  assert.equal(store.getState().consumePendingSeek('remote_new'), 0);

  // Subsequent mid-session sync-state update must NOT auto-sync again in the same session.
  const second = await store.getState().ingestSyncSummary({
    revision: 8,
    trackId: 'remote_later',
    positionSec: 12,
    deviceId: 'android-pixel',
    deviceLabel: 'Android',
  });
  assert.equal(second.restored, false);
  assert.equal(fetchCount, 1);
});

test('entry auto-sync preserves local playback progress when remote target track matches currentSong', async () => {
  const storage = createMemoryStorage();
  const { player, calls } = createMockPlayer({
    currentSong: { id: 'same_song', title: 'Same', audio_url: '/same.mp3' },
    playlist: [{ id: 'same_song', title: 'Same', audio_url: '/same.mp3' }],
    progress: 74,
    audioRef: { current: { pause: () => calls.push('pause'), currentTime: 74 } },
  });

  const store = createPlaybackCheckpointStore({
    storage,
    getPlayerState: () => player,
    getAuthSession: () => ({ authenticated: true, csrfToken: 'tok', user: { accountId: 'accA' } }),
    fetchImpl: async () => ({
      trackId: 'same_song',
      positionSec: 15,
      queueIndex: 0,
      revision: 4,
      deviceId: 'android-1',
      deviceLabel: 'Android',
      track: { id: 'same_song', title: 'Same', audio_url: '/same.mp3', availability: { status: 'available' } },
      queueTracks: [
        { id: 'same_song', title: 'Same', audio_url: '/same.mp3', availability: { status: 'available' } },
        { id: 'next_song', title: 'Next', audio_url: '/next.mp3', availability: { status: 'available' } },
      ],
      unavailableTrackIds: [],
    }),
  });

  store.getState().setSubject('accA');
  const res = await store.getState().ingestSyncSummary({
    revision: 4,
    trackId: 'same_song',
    positionSec: 15,
    deviceId: 'android-1',
    deviceLabel: 'Android',
  });

  assert.equal(res.restored, true);
  assert.equal(res.preservedLocalProgress, true);
  assert.equal(res.positionSec, 74);
  assert.equal(player.progress, 74);
  assert.equal(player.audioRef.current.currentTime, 74);
  assert.equal(store.getState().pendingSeek, null);
  assert.deepEqual(player.playlist.map((s) => s.id), ['same_song', 'next_song']);
  assert.equal(store.getState().syncedSourceLabel, 'Android');
  assert.ok(!calls.includes('progress:0'));
});

test('entry auto-sync defers until queueContextReady and never interrupts active playback', async () => {
  const storage = createMemoryStorage();
  const { player } = createMockPlayer({
    queueContextReady: false,
    isPlaying: false,
  });
  let fetchCount = 0;

  const store = createPlaybackCheckpointStore({
    storage,
    getPlayerState: () => player,
    getAuthSession: () => ({ authenticated: true, csrfToken: 'tok', user: { accountId: 'accA' } }),
    fetchImpl: async () => {
      fetchCount += 1;
      return {
        trackId: 'remote_1',
        positionSec: 20,
        queueIndex: 0,
        revision: 3,
        deviceId: 'android-1',
        deviceLabel: 'Android',
        track: { id: 'remote_1', title: 'R1', audio_url: '/r1.mp3', availability: { status: 'available' } },
        queueTracks: [{ id: 'remote_1', title: 'R1', audio_url: '/r1.mp3', availability: { status: 'available' } }],
        unavailableTrackIds: [],
      };
    },
  });

  store.getState().setSubject('accA');
  const deferredRes = await store.getState().ingestSyncSummary({
    revision: 3,
    trackId: 'remote_1',
    deviceId: 'android-1',
    deviceLabel: 'Android',
  });
  assert.equal(deferredRes.deferred, true);
  assert.equal(fetchCount, 0);

  // User starts playing before context finishes hydrating -> must NOT interrupt!
  player.queueContextReady = true;
  player.isPlaying = true;
  const skippedRes = await store.getState().tryEntryAutoSync();
  assert.equal(skippedRes.restored, false);
  assert.equal(skippedRes.skippedReason, 'playing');
  assert.equal(fetchCount, 0);
  assert.equal(store.getState().syncedSourceLabel, null);
});

test('local track/queue change clears syncedSourceLabel, debounces PUT with Web label, and ignores position-only drift', async () => {
  const storage = createMemoryStorage();
  const timers = createManualTimers();
  const puts = [];
  const { player } = createMockPlayer({
    currentSong: { id: 'song_1', title: 'S1', audio_url: '/s1.mp3' },
    playlist: [
      { id: 'song_1', title: 'S1', audio_url: '/s1.mp3' },
      { id: 'song_2', title: 'S2', audio_url: '/s2.mp3' },
    ],
    progress: 10,
    audioRef: { current: { currentTime: 10 } },
  });

  const store = createPlaybackCheckpointStore({
    storage,
    navigatorLike: { userAgent: 'Mozilla/5.0 Chrome/120.0.0.0 Edg/120.0.0.0' },
    getPlayerState: () => player,
    getAuthSession: () => ({ authenticated: true, csrfToken: 'tok', user: { accountId: 'accA' } }),
    putImpl: async (payload) => {
      puts.push(payload);
      return { ...payload, revision: puts.length, updatedAt: Date.now() };
    },
    fetchImpl: async () => ({
      trackId: 'song_1',
      positionSec: 5,
      queueIndex: 0,
      revision: 2,
      deviceId: 'android-1',
      deviceLabel: 'Android',
      track: { id: 'song_1', title: 'S1', audio_url: '/s1.mp3', availability: { status: 'available' } },
      queueTracks: [
        { id: 'song_1', title: 'S1', audio_url: '/s1.mp3', availability: { status: 'available' } },
        { id: 'song_2', title: 'S2', audio_url: '/s2.mp3', availability: { status: 'available' } },
      ],
      unavailableTrackIds: [],
    }),
    debounceMs: 1800,
    scheduleTimer: timers.scheduleTimer,
    clearTimer: timers.clearTimer,
  });

  store.getState().setSubject('accA');
  await store.getState().ingestSyncSummary({
    revision: 2,
    trackId: 'song_1',
    deviceId: 'android-1',
    deviceLabel: 'Android',
  });
  assert.equal(store.getState().syncedSourceLabel, 'Android');

  // Position drift alone on pause/pagehide must NOT trigger a PUT because fingerprint ignores positionSec.
  player.progress = 85;
  player.audioRef.current.currentTime = 85;
  assert.equal(await store.getState().syncCurrentPlayback(), false);
  assert.equal(puts.length, 0);

  // Local track switch immediately clears syncedSourceLabel and schedules a debounced PUT.
  player.currentSong = { id: 'song_2', title: 'S2', audio_url: '/s2.mp3' };
  store.getState().noteLocalQueueOrTrackChange({ songChanged: true, queueChanged: false });
  assert.equal(store.getState().syncedSourceLabel, null);
  assert.equal(timers.pending.size, 1);
  assert.equal(puts.length, 0);

  await timers.flushAll();
  assert.equal(puts.length, 1);
  assert.equal(puts[0].trackId, 'song_2');
  assert.equal(puts[0].queueIndex, 1);
  assert.equal(puts[0].deviceLabel, 'Web');
});

test('R2 account isolation: logout/switch clears syncedSourceLabel, timers, and ignores stale in-flight PUT/GET', async () => {
  const storage = createMemoryStorage();
  const timers = createManualTimers();
  const putDeferred = createDeferred();
  const getDeferred = createDeferred();
  const { player, calls } = createMockPlayer({
    currentSong: { id: 'song_a', audio_url: '/a.mp3' },
    playlist: [{ id: 'song_a', audio_url: '/a.mp3' }],
    progress: 20,
    audioRef: { current: { currentTime: 20 } },
  });
  let currentAuth = { authenticated: true, csrfToken: 'tokA', user: { accountId: 'accA' } };

  const store = createPlaybackCheckpointStore({
    storage,
    getPlayerState: () => player,
    getAuthSession: () => currentAuth,
    putImpl: () => putDeferred.promise,
    fetchImpl: () => getDeferred.promise,
    scheduleTimer: timers.scheduleTimer,
    clearTimer: timers.clearTimer,
  });

  // 1. Logout during in-flight PUT & pending debounce timer must clear everything and ignore stale response.
  store.getState().setSubject('accA');
  store.setState({ syncedSourceLabel: 'Android' });
  store.getState().noteLocalQueueOrTrackChange({ songChanged: true });
  assert.equal(timers.pending.size, 1);

  const putPromise = store.getState().syncCurrentPlayback();
  assert.equal(store.getState().syncing, true);
  assert.equal(timers.pending.size, 0);

  currentAuth = { authenticated: false, csrfToken: '', user: null };
  store.getState().setSubject(null);
  assert.equal(store.getState().syncing, false);
  assert.equal(store.getState().syncedSourceLabel, null);

  putDeferred.resolve({ trackId: 'song_a', revision: 9, updatedAt: Date.now() });
  assert.equal(await putPromise, false);
  assert.equal(store.getState().remoteSummary, null);
  assert.equal(store.getState().lastSyncedFingerprint, '');

  // 2. Logout and re-login as same account during in-flight GET must not restore stale checkpoint.
  currentAuth = { authenticated: true, csrfToken: 'tokA2', user: { accountId: 'accA' } };
  store.getState().setSubject('accA');
  const getPromise = store.getState().restoreRemoteCheckpoint();
  assert.equal(store.getState().restoring, true);

  store.getState().setSubject(null);
  store.getState().setSubject('accA'); // same subject, incremented generation!
  assert.equal(store.getState().restoring, false);

  getDeferred.resolve({
    trackId: 'song_stale',
    positionSec: 55,
    queueIndex: 0,
    revision: 12,
    deviceId: 'android-1',
    deviceLabel: 'Android',
    track: { id: 'song_stale', title: 'Stale', audio_url: '/stale.mp3' },
    queueTracks: [{ id: 'song_stale', title: 'Stale', audio_url: '/stale.mp3' }],
    unavailableTrackIds: [],
  });
  assert.deepEqual(await getPromise, { restored: false });
  assert.equal(calls.length, 0);
  assert.equal(store.getState().syncedSourceLabel, null);
  assert.equal(store.getState().pendingSeek, null);
  assert.equal(store.getState().appliedCheckpoint, null);

  // 3. Microtask window after logout/account switch BEFORE setSubject() runs must block in-flight GET & PUT.
  const microtaskGetDeferred = createDeferred();
  const microtaskPutDeferred = createDeferred();
  const microtaskPlayer = createMockPlayer({
    currentSong: { id: 'song_m', audio_url: '/m.mp3' },
    playlist: [{ id: 'song_m', audio_url: '/m.mp3' }],
    progress: 10,
    audioRef: { current: { currentTime: 10 } },
  });
  let microtaskAuth = { authenticated: true, csrfToken: 'tokM', user: { accountId: 'accA' } };
  const microtaskStore = createPlaybackCheckpointStore({
    storage: createMemoryStorage(),
    getPlayerState: () => microtaskPlayer.player,
    getAuthSession: () => microtaskAuth,
    fetchImpl: () => microtaskGetDeferred.promise,
    putImpl: () => microtaskPutDeferred.promise,
  });

  microtaskStore.getState().setSubject('accA');
  const pendingGetBeforeEffect = microtaskStore.getState().restoreRemoteCheckpoint();
  // Simulate authSession logout in useUIStore BEFORE React useEffect calls setSubject(null).
  microtaskAuth = { authenticated: false, csrfToken: '', user: null };
  microtaskGetDeferred.resolve({
    trackId: 'song_leaked',
    positionSec: 30,
    queueIndex: 0,
    revision: 20,
    deviceId: 'android-1',
    deviceLabel: 'Android',
    track: { id: 'song_leaked', title: 'Leaked', audio_url: '/leaked.mp3' },
    queueTracks: [{ id: 'song_leaked', title: 'Leaked', audio_url: '/leaked.mp3' }],
    unavailableTrackIds: [],
  });
  assert.deepEqual(await pendingGetBeforeEffect, { restored: false });
  assert.equal(microtaskPlayer.calls.length, 0);
  assert.equal(microtaskStore.getState().syncedSourceLabel, null);
  assert.equal(microtaskStore.getState().appliedCheckpoint, null);
  assert.equal(microtaskStore.getState().pendingSeek, null);

  // Also verify account switch (accA -> accB) before setSubject('accB') runs blocks in-flight PUT.
  microtaskAuth = { authenticated: true, csrfToken: 'tokA3', user: { accountId: 'accA' } };
  microtaskStore.getState().setSubject(null);
  microtaskStore.getState().setSubject('accA');
  microtaskStore.getState().noteLocalQueueOrTrackChange({ songChanged: true });
  const pendingPutBeforeEffect = microtaskStore.getState().syncCurrentPlayback();
  microtaskAuth = { authenticated: true, csrfToken: 'tokB', user: { accountId: 'accB' } };
  microtaskPutDeferred.resolve({ trackId: 'song_m', revision: 21, updatedAt: Date.now() });
  assert.equal(await pendingPutBeforeEffect, false);
  assert.equal(microtaskStore.getState().remoteSummary, null);
  assert.equal(microtaskStore.getState().lastSyncedFingerprint, '');

  // 4. Per-subject persistence of lastAppliedRevision is isolated between accounts.
  assert.equal(
    isRemoteCheckpointActionable(
      { revision: 5, trackId: 't1', deviceId: 'android-1' },
      { localDeviceId: store.getState().localDeviceId, lastAppliedRevision: 5 },
    ),
    false,
  );
  assert.equal(
    isRemoteCheckpointActionable(
      { revision: 6, trackId: 't1', deviceId: 'android-1' },
      { localDeviceId: store.getState().localDeviceId, lastAppliedRevision: 5 },
    ),
    true,
  );
});

test('reload reads an independent summary and a hydrated paused queue cannot overwrite it on hide', async () => {
  const storage = createMemoryStorage();
  const remote = { id: 'from_android', audio_url: '/new.mp3' };
  const old = { id: 'from_web_cache', audio_url: '/old.mp3' };
  const { player } = createMockPlayer({ currentSong: old, playlist: [old] });
  const summary = { trackId: remote.id, revision: 8, deviceId: 'android', deviceLabel: 'Android' };
  let reads = 0;
  let writes = 0;
  const openStore = () => {
    const store = createPlaybackCheckpointStore({
      storage,
      getPlayerState: () => player,
      getAuthSession: () => ({ authenticated: true, user: { accountId: 'accA' } }),
      fetchSummaryImpl: async ({ summaryOnly }) => { assert.equal(summaryOnly, true); reads++; return summary; },
      fetchImpl: async () => ({ ...summary, track: remote, queueTracks: [remote] }),
      putImpl: async () => { writes++; return summary; },
    });
    store.getState().setSubject('accA');
    return store.getState();
  };

  const first = openStore();
  assert.equal(await first.syncCurrentPlayback({ keepalive: true }), false);
  assert.equal((await first.checkEntryCheckpoint()).restored, true);
  assert.equal(player.currentSong.id, remote.id);
  assert.equal(player.isPlaying, false);
  const reloaded = openStore();
  assert.equal((await reloaded.checkEntryCheckpoint()).restored, false);
  assert.equal(await reloaded.syncCurrentPlayback({ keepalive: true }), false);
  assert.equal(reads, 2);
  assert.equal(writes, 0);
});

test('a legacy already-applied revision cannot hide an Android checkpoint while the local song is different', async () => {
  const storage = createMemoryStorage();
  storage.setItem('flaretune:checkpoint-applied:v1:accA', '28');
  const webSong = { id: 'web-old', audio_url: '/old.mp3' };
  const androidSong = { id: 'android-current', audio_url: '/android.mp3' };
  const playlist = [androidSong, webSong];
  const { player } = createMockPlayer({ currentSong: webSong, playlist, progress: 57 });
  const summary = { trackId: androidSong.id, revision: 28, deviceId: 'android-pad', deviceLabel: 'Android' };
  const timers = createManualTimers();
  let detailReads = 0;
  const open = () => {
    const store = createPlaybackCheckpointStore({
      storage,
      getPlayerState: () => player,
      getAuthSession: () => ({ authenticated: true, user: { accountId: 'accA' } }),
      fetchSummaryImpl: async () => summary,
      fetchImpl: async () => { detailReads++; return { ...summary, track: androidSong, queueTracks: playlist }; },
      scheduleTimer: timers.scheduleTimer,
      clearTimer: timers.clearTimer,
    });
    store.getState().setSubject('accA');
    return store;
  };

  const repaired = open();
  assert.equal((await repaired.getState().checkEntryCheckpoint()).restored, true);
  assert.equal(player.currentSong.id, androidSong.id);
  assert.deepEqual(player.playlist, playlist);
  assert.equal(player.progress, 0);
  assert.equal(player.isPlaying, false);
  assert.equal(repaired.getState().syncedSourceLabel, 'Android');
  assert.equal(detailReads, 1);

  const reloaded = open();
  assert.equal((await reloaded.getState().checkEntryCheckpoint()).restored, false);
  assert.equal(reloaded.getState().syncedSourceLabel, 'Android');
  assert.equal(detailReads, 1, 'matching local queue avoids expanding the remote snapshot');

  player.playlist = [webSong];
  const lostQueue = open();
  assert.equal((await lostQueue.getState().checkEntryCheckpoint()).restored, true);
  assert.deepEqual(player.playlist, playlist);
  assert.equal(detailReads, 2, 'same song with a different queue must be verified and recovered');

  player.currentSong = webSong;
  lostQueue.getState().noteLocalQueueOrTrackChange({ songChanged: true });
  const localSelection = open();
  assert.equal((await localSelection.getState().checkEntryCheckpoint()).restored, false);
  assert.equal(localSelection.getState().syncedSourceLabel, null);
  assert.equal(player.currentSong.id, webSong.id);
  assert.equal(detailReads, 2, 'an explicit Web selection survives refresh without re-adopting an old revision');
});

test('a failed Android restore can recover the same revision and then preserve an explicit Web selection', async () => {
  const storage = createMemoryStorage();
  storage.setItem('flaretune:checkpoint-applied:v1:accA', '31');
  storage.setItem('flaretune:checkpoint-closed:v1:accA', '49');
  const webSong = { id: 'old_web', audio_url: '/old.mp3' };
  const { player } = createMockPlayer({ currentSong: webSong, playlist: [webSong], progress: 57 });
  const android = { id: 'trk_pad', mediaUrl: '/media/tracks/trk_pad', availability: { status: 'available' } };
  const summary = { trackId: android.id, revision: 49, deviceId: 'pad', deviceLabel: 'Android' };
  const timers = createManualTimers();
  let detailReads = 0;
  let detail = { ...summary, track: null, queueTracks: [], unavailableTrackIds: [android.id] };
  const open = () => {
    const store = createPlaybackCheckpointStore({
      storage, getPlayerState: () => player, fetchSummaryImpl: async () => summary,
      getAuthSession: () => ({ authenticated: true, user: { accountId: 'accA' } }),
      fetchImpl: async () => { detailReads++; return detail; },
      scheduleTimer: timers.scheduleTimer, clearTimer: timers.clearTimer,
    });
    store.getState().setSubject('accA');
    return store;
  };

  assert.deepEqual(await open().getState().checkEntryCheckpoint(), { restored: false, skippedCount: 1 });
  assert.equal(player.currentSong, webSong);
  assert.equal(storage.getItem('flaretune:checkpoint-closed:v2:accA'), null);
  detail = { ...summary, track: android, queueTracks: [android], unavailableTrackIds: [] };
  const recovered = open();
  assert.equal((await recovered.getState().checkEntryCheckpoint()).restored, true);
  assert.equal(player.currentSong.id, android.id);
  assert.equal(player.progress, 0);
  assert.equal(player.isPlaying, false);
  const reloaded = open();
  assert.equal((await reloaded.getState().checkEntryCheckpoint()).restored, false);
  assert.equal(reloaded.getState().syncedSourceLabel, 'Android');
  assert.equal(detailReads, 2);

  player.currentSong = webSong;
  player.playlist = [webSong];
  reloaded.getState().noteLocalQueueOrTrackChange({ songChanged: true });
  assert.equal(reloaded.getState().syncedSourceLabel, null);
  assert.equal(storage.getItem('flaretune:checkpoint-closed:v2:accA'), '49');
  assert.equal((await open().getState().checkEntryCheckpoint()).restored, false);
  assert.equal(player.currentSong, webSong);
  assert.equal(detailReads, 2);
});

test('an intentional close remains effective for an applied revision', async () => {
  const storage = createMemoryStorage();
  storage.setItem('flaretune:checkpoint-applied:v3:accA', JSON.stringify({ revision: 49, fingerprint: '["pad",["pad"]]' }));
  storage.setItem('flaretune:checkpoint-closed:v2:accA', '49');
  const webSong = { id: 'web_selection', audio_url: '/web.mp3' };
  const { player } = createMockPlayer({ currentSong: webSong, playlist: [webSong] });
  let detailReads = 0;
  const store = createPlaybackCheckpointStore({
    storage, getPlayerState: () => player,
    getAuthSession: () => ({ authenticated: true, user: { accountId: 'accA' } }),
    fetchSummaryImpl: async () => ({ trackId: 'pad', revision: 49, deviceId: 'pad' }),
    fetchImpl: async () => { detailReads++; },
  });
  store.getState().setSubject('accA');
  assert.equal((await store.getState().checkEntryCheckpoint()).restored, false);
  assert.equal(player.currentSong, webSong);
  assert.equal(detailReads, 0);
});

test('an unreadable old receipt cannot discard a newer intentional close', async () => {
  const storage = createMemoryStorage();
  storage.setItem('flaretune:checkpoint-applied:v2:accA', '{invalid');
  storage.setItem('flaretune:checkpoint-applied:v3:accA', JSON.stringify({ revision: 49, fingerprint: '["pad",["pad"]]' }));
  storage.setItem('flaretune:checkpoint-closed:v2:accA', '49');
  const webSong = { id: 'web_selection', audio_url: '/web.mp3' };
  const { player } = createMockPlayer({ currentSong: webSong, playlist: [webSong] });
  const padSong = { id: 'pad', audio_url: '/pad.mp3' };
  let detailReads = 0;
  const summary = { trackId: padSong.id, revision: 49, deviceId: 'android' };
  const store = createPlaybackCheckpointStore({
    storage, getPlayerState: () => player,
    getAuthSession: () => ({ authenticated: true, user: { accountId: 'accA' } }),
    fetchSummaryImpl: async () => summary,
    fetchImpl: async () => { detailReads++; return { ...summary, track: padSong, queueTracks: [padSong] }; },
  });
  store.getState().setSubject('accA');
  assert.equal((await store.getState().checkEntryCheckpoint()).restored, false);
  assert.equal(player.currentSong, webSong);
  assert.equal(detailReads, 0);
});

test('a Web tab with an older receipt protects a local choice from another tab’s late restore', async () => {
  const storage = createMemoryStorage();
  const android = { id: 'android-current', audio_url: '/android.mp3' };
  const web = { id: 'web-selection', audio_url: '/web.mp3' };
  const summary = { trackId: android.id, revision: 28, deviceId: 'pad', deviceLabel: 'Android' };
  const detail = { ...summary, track: android, queueTracks: [android, web] };
  const timers = createManualTimers();
  const open = (player, fetchImpl = async () => detail) => {
    const store = createPlaybackCheckpointStore({
      storage,
      getPlayerState: () => player,
      getAuthSession: () => ({ authenticated: true, user: { accountId: 'accA' } }),
      fetchSummaryImpl: async () => summary,
      fetchImpl,
      scheduleTimer: timers.scheduleTimer,
      clearTimer: timers.clearTimer,
    });
    store.getState().setSubject('accA');
    return store;
  };
  const first = createMockPlayer({ currentSong: android, playlist: [android, web] }).player;
  storage.setItem('flaretune:checkpoint-applied:v3:accA', JSON.stringify({ revision: 27, fingerprint: '["android-current",["android-current","web-selection"]]' }));
  const localTab = open(first);
  assert.equal(localTab.getState().appliedCheckpoint.revision, 27);
  const tabWithRestoredQueue = open(first);
  assert.equal((await tabWithRestoredQueue.getState().checkEntryCheckpoint()).restored, true);

  const older = createMockPlayer({ currentSong: web, playlist: [android, web] }).player;
  const deferred = createDeferred();
  const olderTab = open(older, () => deferred.promise);
  const checking = olderTab.getState().checkEntryCheckpoint();
  await Promise.resolve();
  assert.equal(olderTab.getState().restoring, true);

  first.currentSong = web;
  localTab.getState().noteLocalQueueOrTrackChange({ songChanged: true });
  assert.equal(localTab.getState().appliedCheckpoint.revision, 28);
  deferred.resolve(detail);
  assert.equal((await checking).restored, false);
  assert.equal(older.currentSong.id, web.id);
  const refreshed = open(first);
  assert.equal((await refreshed.getState().checkEntryCheckpoint()).restored, false);
  assert.equal(refreshed.getState().syncedSourceLabel, null);
});

test('a new local choice made during restore cancels the remote apply and still publishes', async () => {
  const track = { id: 'local_choice', audio_url: '/local.mp3' };
  const getResponse = createDeferred();
  const { player } = createMockPlayer();
  const timers = createManualTimers();
  const writes = [];
  const store = createPlaybackCheckpointStore({
    storage: createMemoryStorage(),
    getPlayerState: () => player,
    getAuthSession: () => ({ authenticated: true, user: { accountId: 'accA' } }),
    fetchImpl: () => getResponse.promise,
    putImpl: async (payload) => { writes.push(payload.trackId); return { ...payload, revision: 9 }; },
    scheduleTimer: timers.scheduleTimer,
    clearTimer: timers.clearTimer,
  });
  store.getState().setSubject('accA');
  const restore = store.getState().restoreRemoteCheckpoint();
  player.currentSong = track;
  player.playlist = [track];
  store.getState().noteLocalQueueOrTrackChange({ songChanged: true });
  await timers.flushAll();
  const remote = { id: 'remote', audio_url: '/remote.mp3' };
  getResponse.resolve({ track: remote, queueTracks: [remote], revision: 8 });
  assert.equal((await restore).restored, false);
  await timers.flushAll();
  assert.equal(player.currentSong.id, track.id);
  assert.deepEqual(writes, [track.id]);
});

test('a local edit during an in-flight publish eventually sends the newest queue in order', async () => {
  const { player } = createMockPlayer();
  const timers = createManualTimers();
  const first = createDeferred();
  const writes = [];
  const store = createPlaybackCheckpointStore({
    storage: createMemoryStorage(),
    getPlayerState: () => player,
    getAuthSession: () => ({ authenticated: true, user: { accountId: 'accA' } }),
    putImpl: async (payload) => {
      writes.push(payload.trackId);
      if (writes.length === 1) await first.promise;
      return { ...payload, revision: writes.length };
    },
    scheduleTimer: timers.scheduleTimer,
    clearTimer: timers.clearTimer,
  });
  store.getState().setSubject('accA');
  const select = (id) => {
    player.currentSong = { id, audio_url: `/${id}.mp3` };
    player.playlist = [player.currentSong];
    store.getState().noteLocalQueueOrTrackChange({ songChanged: true });
  };
  select('first');
  const published = store.getState().syncCurrentPlayback();
  select('last');
  await timers.flushAll();
  assert.deepEqual(writes, ['first']);
  first.resolve();
  assert.equal(await published, true);
  await timers.flushAll();
  assert.deepEqual(writes, ['first', 'last']);
});
