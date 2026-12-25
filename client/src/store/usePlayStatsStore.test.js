import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import { resetStats, usePlayStatsStore, useUIStore, resetSyncBackoff } from './playStatsTestSupport.js';

function readSubmittedBody(init) {
  const { events } = JSON.parse(init.body);
  return { events: events.map(({ eventId, trackId, playedAt }) => ({ event_id: eventId, song_id: trackId, played_at: playedAt })) };
}

test('a failed receipt survives in-memory account changes, retries unchanged and updates only its history revision', async t => {
  resetStats();
  const get = usePlayStatsStore.getState;
  get().setSubject('alpha');
  const origin = { kind: 'album', id: 'alb_123', title: 'Private local copy' };
  const event = get().recordQualifiedPlay({ id: 's1' }, null, { mode: 'manual', origin });
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    assert.equal(init.headers['X-FlareTune-Expected-Account'], 'alpha');
    requests.push(JSON.parse(init.body).events);
    if (requests.length === 1) throw new Error('offline');
    return Response.json({ ok: true, data: { recorded: 1, acceptedEventIds: [event.event_id], historyRevision: 17 } });
  });
  try {
    assert.equal((await get().flushQueue({ force: true })).ok, false);
    get().setSubject('beta');
    assert.deepEqual(get().pendingQueue, []);
    assert.equal(get().historyRevision, null);
    get().setSubject('alpha');
    assert.deepEqual(get().pendingQueue, [event]);
    assert.equal((await get().flushQueue({ force: true })).ok, true);
    assert.deepEqual(requests[0], [{ eventId: event.event_id, trackId: event.song_id, playedAt: event.played_at,
      mode: 'manual', originKind: 'album', originId: 'alb_123' }]);
    assert.deepEqual(requests[0], requests[1]);
    assert.deepEqual(get().pendingQueue, []);
    assert.equal(get().historyRevision, 17);
    assert.equal(get().totalPlays, 1);
    get().setSubject(null);
    assert.equal(get().historyRevision, null);
  } finally { resetSyncBackoff(); }
});

test('usePlayStatsStore: a qualified play immediately updates local aggregates without writing localStorage', () => {
  resetStats({ ownerSubject: 'account-a', identityReady: true });
  const store = usePlayStatsStore.getState();
  store.recordQualifiedPlay({ id: 'song-1', title: 'Song One', artist: 'Artist' });
  store.recordQualifiedPlay({ id: 'song-2', title: 'Song Two', artist: 'Artist' });
  store.recordQualifiedPlay({ id: 'song-1', title: 'Song One', artist: 'Artist' });

  const state = usePlayStatsStore.getState();
  assert.equal(state.getPlayCount('song-1'), 2);
  assert.equal(state.totalPlays, 3);
  assert.equal(state.totalUniqueSongs, 2);
  assert.equal(state.pendingQueue.length, 3);
  assert.equal(new Set(state.pendingQueue.map((item) => item.event_id)).size, 3);
  assert.deepEqual(state.topSongs.map((song) => [song.id, song.play_count]), [
    ['song-1', 2],
    ['song-2', 1],
  ]);
  assert.equal(globalThis.localStorage.length, 0, 'online store does not persist offline event queues');
});

test('usePlayStatsStore: plays without a confirmed owner are discarded and account changes clear private state', () => {
  resetStats({ identityReady: true });
  usePlayStatsStore.getState().recordQualifiedPlay({ id: 'guest-song', title: 'Guest Song' });

  assert.equal(usePlayStatsStore.getState().pendingQueue.length, 0);
  assert.deepEqual(usePlayStatsStore.getState().topSongs, []);

  usePlayStatsStore.getState().setSubject('account-a');
  usePlayStatsStore.getState().setSubject('account-b');
  const accountB = usePlayStatsStore.getState();
  assert.equal(accountB.ownerSubject, 'account-b');
  assert.deepEqual(accountB.pendingQueue, []);
  assert.deepEqual(accountB.playCounts, {});
  assert.deepEqual(accountB.topSongs, []);
  assert.equal(accountB.totalPlays, 0);

  usePlayStatsStore.getState().setSubject(null);
  assert.equal(usePlayStatsStore.getState().ownerSubject, null);
  assert.deepEqual(usePlayStatsStore.getState().pendingQueue, []);
});

test('usePlayStatsStore: first play uploads by ten minutes while stats wait one hour', async () => {
  resetStats();
  mock.timers.enable({ apis: ['Date', 'setTimeout'], now: new Date(1_000_000) });
  const requests = [];
  globalThis.fetch = async (_url, init) => {
    requests.push(init.method);
    if (init.method === 'GET') {
      return Response.json({ ok: true, data: { tracks: [], playCounts: {}, totalPlays: 0, totalUniqueSongs: 0 } });
    }
    const { events } = readSubmittedBody(init);
    return Response.json({ ok: true, data: { recorded: events.length, acceptedEventIds: events.map((event) => event.event_id) } });
  };
  try {
    const store = usePlayStatsStore.getState();
    store.setSubject('account-a');
    assert.equal((await store.synchronizeAccountStats()).ok, true);
    assert.deepEqual(requests, ['GET']);
    store.recordQualifiedPlay('song-1');
    mock.timers.tick(599_999);
    await Promise.resolve();
    assert.deepEqual(requests, ['GET']);
    mock.timers.tick(1);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(requests, ['GET', 'POST']);
  } finally {
    mock.timers.reset();
    resetSyncBackoff();
  }
});

test('usePlayStatsStore: 51 events flush in three D1-safe batches of 25/25/1', async () => {
  resetStats();
  const store = usePlayStatsStore.getState();
  store.setSubject('account-batch');
  for (let i = 0; i < 51; i += 1) {
    store.recordQualifiedPlay({ id: `song-${i}`, title: `Song ${i}` });
  }
  const sizes = [];
  globalThis.fetch = async (_url, init) => {
    const { events } = readSubmittedBody(init);
    sizes.push(events.length);
    return Response.json({ ok: true, data: { recorded: events.length, acceptedEventIds: events.map(e => e.event_id) } });
  };
  try {
    const [first, second] = await Promise.all([
      store.flushQueue({ force: true }),
      store.flushQueue({ force: true }),
    ]);
    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    assert.deepEqual(sizes, [25, 25, 1]);
    assert.equal(usePlayStatsStore.getState().pendingQueue.length, 0);
  } finally {
    resetSyncBackoff();
  }
});

test('usePlayStatsStore: partial/rejected acknowledgements clear only confirmed ids and keep remaining plays', async () => {
  resetStats();
  const store = usePlayStatsStore.getState();
  store.setSubject('account-partial');
  const e1 = store.recordQualifiedPlay({ id: 'yt:abc12345678', source: 'youtube', title: 'YT' });
  const e2 = store.recordQualifiedPlay({ id: 'local-1', title: 'Local' });
  const e3 = store.recordQualifiedPlay({ id: 'local-2', title: 'Deferred' });
  globalThis.fetch = async () => Response.json({
    ok: true,
    data: { acceptedEventIds: [e1.event_id], rejectedEventIds: [e2.event_id] },
  });
  try {
    const result = await store.flushQueue({ force: true });
    assert.equal(result.ok, true);
    assert.equal(result.submitted, 1);
    assert.equal(result.rejected, 1);
    assert.deepEqual(usePlayStatsStore.getState().pendingQueue.map(e => e.event_id), [e3.event_id]);
  } finally {
    resetSyncBackoff();
  }
});

test('usePlayStatsStore: explicit keepalive flush submits pending events', async () => {
  resetStats();
  const store = usePlayStatsStore.getState();
  store.setSubject('account-keepalive');
  const e1 = store.recordQualifiedPlay({ id: 'song-k1', title: 'Keepalive' });
  let capturedKeepalive = false;
  globalThis.fetch = async (_url, init) => {
    capturedKeepalive = init.keepalive;
    return Response.json({ ok: true, data: { recorded: 1, acceptedEventIds: [e1.event_id] } });
  };
  try {
    const result = await store.flushQueue({ keepalive: true, force: true });
    assert.equal(result.ok, true);
    assert.equal(capturedKeepalive, true);
    assert.equal(usePlayStatsStore.getState().pendingQueue.length, 0);
  } finally {
    resetSyncBackoff();
  }
});

test('useUIStore: failed session verification clears identity-bound stats immediately', () => {
  resetStats({ ownerSubject: 'account-a', identityReady: true, playCounts: { s1: 3 }, totalPlays: 3, totalUniqueSongs: 1 });
  useUIStore.getState().setAuthSession({ authenticated: false, user: null, csrfToken: null });
  usePlayStatsStore.getState().setSubject(null);
  assert.equal(usePlayStatsStore.getState().ownerSubject, null);
  assert.equal(usePlayStatsStore.getState().totalPlays, 0);
});
