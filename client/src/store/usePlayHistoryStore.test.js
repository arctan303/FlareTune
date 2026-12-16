import assert from 'node:assert/strict';
import test from 'node:test';

const memoryStore = new Map();
globalThis.localStorage = {
  getItem: (key) => memoryStore.get(key) ?? null,
  setItem: (key, val) => memoryStore.set(key, String(val)),
  removeItem: (key) => memoryStore.delete(key),
  clear: () => memoryStore.clear(),
};

const { usePlayHistoryStore, formatRelativeTime, MAX_HISTORY_COUNT } = await import('./usePlayHistoryStore.js');
const { setUiLanguage } = await import('../i18n/index.js');

test('formatRelativeTime returns accurate human-readable intervals', () => {
  setUiLanguage('zh');
  const now = Date.now();
  assert.equal(formatRelativeTime(now - 10 * 1000), '刚刚');
  assert.equal(formatRelativeTime(now - 5 * 60 * 1000), '5分钟前');
  assert.equal(formatRelativeTime(now - 2 * 3600 * 1000), '2小时前');
  assert.equal(formatRelativeTime(now - 24 * 3600 * 1000), '昨天');
  setUiLanguage('en');
  assert.equal(formatRelativeTime(now - 10 * 1000), 'just now');
  assert.equal(formatRelativeTime(now - 5 * 60 * 1000), '5 minutes ago');
});

const { createStore } = await import('zustand/vanilla');
const { createAccountHistory } = await import('./accountHistory.js');
const now = Date.now();
const song = id => ({ id, title: 'Song', artist: 'Artist', audio_url: '/media/track.mp3' });
const track = (id, age = 0) => ({ ...song(id), playedAt: now - age, lastEventId: 'evt-' + id,
  availability: { status: 'available' }, mediaUrl: '/media/track.mp3',
  playCount: 1, manualCount: 1, lastManualAt: now - age });
const snapshot = (revision, tracks = [], artists = [], collections = []) => ({ revision, tracks, artists, collections });
const fixture = request => {
  const store = createStore((set, get) => ({ ...createAccountHistory(set, get, request), pastQueues: [] }));
  store.getState().setSubject('alpha');
  return store.getState;
};
const event = (id, songId, origin, mode = 'manual') => ({ event_id: id, played_at: Date.now(),
  song_id: songId, mode, originKind: origin?.kind, originId: origin?.id });

test('effective plays deduplicate by stable id, record only the real entry and leave past queues independent', () => {
  memoryStore.clear();
  const get = usePlayHistoryStore.getState;
  get().setSubject('one');
  const artist = { kind: 'artist', id: 'artist-1', name: 'Artist' };
  const album = { kind: 'album', id: 'album-1', title: 'Album' };
  const play = (id, songId, origin, mode) => get().recordQualifiedPlay('one', event(id, songId, origin, mode),
    { ...song(songId), artists: [artist], albumId: album.id }, origin);
  play('p1', 's1');
  assert.deepEqual([get().artistHistory, get().collectionHistory], [[], []]);
  play('p2', 's2', artist);
  play('p3', 's1', album);
  play('p3', 's1', album);
  play('p4', 's1', album, 'repeat');
  assert.deepEqual(get().history.map(row => [row.id, row.playCount]), [['s1', 3], ['s2', 1]]);
  assert.deepEqual(get().artistHistory.map(row => row.id), [artist.id]);
  assert.deepEqual(get().collectionHistory.map(row => [row.id, row.playCount, row.manualCount]), [[album.id, 2, 1]]);
  get().recordPastQueue({ songs: [song('local')] });
  const stored = JSON.parse(memoryStore.get('music-play-history-v2')).state;
  assert.equal(stored.pastQueues.length, 1);
  assert.equal(stored.history, undefined);
  get().setSubject('two');
  assert.deepEqual([get().history, get().artistHistory, get().collectionHistory, get().pastQueues], [[], [], [], []]);
});

test('upgrade retains only past queues and never guesses intent from old visits or early starts', () => {
  const prior = { subject: 'alpha', pastQueues: [{ id: 'q1' }], artistHistory: [{ id: 'a' }],
    collectionHistory: [{ id: 'p' }], history: [song('t')] };
  assert.deepEqual(usePlayHistoryStore.persist.getOptions().migrate(prior, 3),
    { subject: 'alpha', pastQueues: [{ id: 'q1' }] });
});

test('same-owner cache preserves external identities, recency, limits and aliases without leaking to other instances', async () => {
  memoryStore.clear();
  const yt = { ...track('yt:QBtVFL0Qefs'), source:'youtube', sourceId:'QBtVFL0Qefs',
    mediaUrl:'/media/youtube/audio/QBtVFL0Qefs',artists:[{id:'yt:artist:UCtest',name:'A'}],albumId:'yt:album:MPREb_a' };
  const rows = Array.from({ length: 110 }, (_, i) => track('bulk-' + i, i + 1)).reverse();
  const data = snapshot(3, [...rows, yt, { ...yt, playedAt: now - 300 }],
    [{ id: 'art_youtube_abc', canonicalArtistId: 'art_loc_artist', name: 'Artist', playedAt: now }]);
  const get = fixture(async () => data);
  assert.equal(await get().refreshHistory(), true);
  assert.equal(get().history.length, MAX_HISTORY_COUNT);
  const cached = fixture(() => assert.fail('a fresh cache should be reusable'));
  const saved = cached().history[0];
  assert.equal(saved.source, 'youtube');
  assert.equal(saved.sourceId, 'QBtVFL0Qefs');
  assert.equal(saved.artists[0].id, 'yt:artist:UCtest');
  assert.equal(saved.albumId, 'yt:album:MPREb_a');
  assert.equal(saved.audio_url, '/media/youtube/audio/QBtVFL0Qefs');
  assert.equal(cached().artistHistory[0].id, 'art_loc_artist');
  assert.equal(await cached().refreshHistory({ revision: 3 }), true);
  cached().setSubject('alpha', 'https://other.example');
  assert.deepEqual(cached().history, []);
  cached().setSubject('beta');
  assert.deepEqual(cached().history, []);
  cached().setSubject(null);
  assert.equal(await cached().refreshHistory(), false);
});

test('deletion uses the displayed revision, retires older reads and accepts genuinely later plays', async () => {
  memoryStore.clear();
  const late = Promise.withResolvers();
  const calls = [];
  const get = fixture(async ({ mutation, signal }) => {
    calls.push({ mutation, signal });
    if (mutation) return snapshot(8);
    return calls.length === 1 ? snapshot(7, [track('old')]) : late.promise;
  });
  await get().refreshHistory();
  const refresh = get().refreshHistory({ force: true });
  await Promise.resolve();
  assert.deepEqual(await get().removeSongs(['old', 'old']), { ok: true });
  assert.equal(calls[1].signal.aborted, true);
  assert.deepEqual(calls[2].mutation, { expectedRevision: 7, kind: 'track', ids: ['old'] });
  late.resolve(snapshot(7, [track('old')]));
  assert.equal(await refresh, false);
  assert.equal(get().revision, 8);
  assert.deepEqual(get().history, []);
  assert.deepEqual(get().continueBatch, []);
  const same = fixture(() => assert.fail('cached cleared history should suffice'));
  assert.deepEqual(same().history, []);
  get().recordQualifiedPlay('alpha', event('later', 'old'), song('old'));
  assert.equal(get().history[0].lastEventId, 'later');
});

test('a conflict refreshes without retrying the deletion, and network failure keeps the last good batch', async () => {
  memoryStore.clear();
  const writes = [];
  let requests = 0;
  const get = fixture(async ({ mutation }) => {
    if (mutation) {
      writes.push(mutation);
      throw Object.assign(new Error('Conflict'), { status: 409 });
    }
    requests++;
    if (requests === 1) return snapshot(4, [track('old')]);
    if (requests === 2) return snapshot(5, [track('other-device')]);
    throw new Error('Offline');
  });
  await get().refreshHistory();
  assert.deepEqual(await get().clearCollectionHistory(), { ok: false, conflict: true });
  assert.deepEqual(writes, [{ expectedRevision: 4, kind: 'collection' }]);
  assert.deepEqual(get().history.map(row => row.id), ['other-device']);
  const batch = get().continueBatch;
  assert.equal(await get().refreshHistory({ revision: 6 }), false);
  assert.strictEqual(get().continueBatch, batch);
  assert.equal(get().historyError, true);
});

test('the same subject returning after logout does not accept an earlier request or insert an old event', async () => {
  memoryStore.clear();
  const delayed = Promise.withResolvers();
  const get = fixture(() => delayed.promise);
  const pending = get().refreshHistory();
  await Promise.resolve();
  get().setSubject(null);
  get().setSubject('beta');
  get().recordQualifiedPlay('alpha', event('stale', 's'), song('s'));
  assert.deepEqual(get().history, []);
  get().setSubject('alpha');
  delayed.resolve(snapshot(99, [track('wrong')]));
  assert.equal(await pending, false);
  assert.deepEqual(get().history, []);
  assert.equal(get().revision, null);
});

test('a later deletion from another tab takes precedence over a delayed read and a throttled probe', async () => {
  memoryStore.clear();
  const writer = fixture(({ mutation }) => mutation ? snapshot(5) : snapshot(4, [track('previous')]));
  await writer().refreshHistory();
  const deferred = Promise.withResolvers();
  const reading = fixture(() => deferred.promise);
  const hidden = fixture(() => assert.fail('use the newer local revision'));
  const read = reading().refreshHistory({ force: true });
  await Promise.resolve();
  assert.equal((await writer().clearHistory()).ok, true);
  deferred.resolve(snapshot(4, [track('stale')]));
  assert.equal(await read, true);
  assert.deepEqual(reading().history, []);
  assert.equal(await hidden().refreshHistory({ revision: 4 }), true);
  assert.equal(hidden().revision, 5);
  assert.deepEqual(hidden().continueBatch, []);
});

test('a failed cache replacement on delete evicts the earlier snapshot', async t => {
  memoryStore.clear();
  const writer = fixture(({ mutation }) => mutation ? snapshot(8) : snapshot(7, [track('old')]));
  await writer().refreshHistory();
  t.mock.method(globalThis.localStorage, 'setItem', () => { throw new Error('quota'); });
  assert.equal((await writer().clearHistory()).ok, true);
  const next = fixture(() => snapshot(8));
  assert.deepEqual(next().history, []);
  assert.equal(next().revision, null);
});

test('an in-flight read keeps a newer local receipt but playing does not reshuffle the current shelf', async () => {
  memoryStore.clear();
  const deferred = Promise.withResolvers();
  const get = fixture(() => deferred.promise);
  const read = get().refreshHistory();
  get().recordQualifiedPlay('alpha', event('new', 'new'), song('new'));
  deferred.resolve(snapshot(5, [track('server', 1000)]));
  assert.equal(await read, true);
  assert.deepEqual(get().history.map(row => row.id), ['new', 'server']);
  const initial = get().continueBatch;
  get().recordQualifiedPlay('alpha', event('newer', 'newer'), song('newer'));
  assert.strictEqual(get().continueBatch, initial);
  get().refreshContinueListening();
  assert.ok(get().continueBatch.some(item => item.key === 'song:newer'));
});

test('an idle history probe only reorders on arrival if playback is still idle, including joined reads', async () => {
  for (const join of [false, true]) {
    for (const playingOnArrival of [false, true]) {
      memoryStore.clear();
      let playing = false;
      const deferred = Promise.withResolvers();
      let count = 0;
      const get = fixture(() => ++count === 1 ? snapshot(1, [track('first', 1000)]) : deferred.promise);
      await get().refreshHistory();
      const first = join && get().refreshHistory({ force: true });
      const update = get().refreshHistory({ revision: 2, rebuild: () => !playing });
      playing = playingOnArrival;
      deferred.resolve(snapshot(2, [track('new'), track('first', 1000)]));
      if (join) assert.equal(await first, true);
      assert.equal(await update, true);
      assert.equal(count, 2);
      assert.deepEqual(get().history.map(t => t.id), ['new', 'first']);
      assert.deepEqual(get().continueBatch.map(c => c.song.id), playing ? ['first'] : ['new', 'first']);
    }
  }
});
