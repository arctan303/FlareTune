import test from 'node:test';
import assert from 'node:assert/strict';
import { AccountPlaylistRequestError, createAccountPlaylistStore, isAccountPlaylistStaleError, refreshAccountBrowsing } from './accountPlaylists.js';
import { useUIStore } from './store/useUIStore.js';
import { createBrowseSync, readBrowseSnapshot } from './services/accountBrowseSync.js';

const response = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { 'Content-Type': 'application/json' },
});

test('a changed catalog revalidates only opened cached lists, keeps offline tracks and survives a snapshot reload', async t => {
  const snapshots = new Map();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: key => snapshots.get(key), setItem: (key, value) => snapshots.set(key, value),
  } });
  t.after(() => { if (previous) Object.defineProperty(globalThis, 'localStorage', previous); else delete globalThis.localStorage; });
  const base = '/fixture';
  const summary = { id: 'p', kind: 'regular', revision: 2 };
  let revision = 1, offline = false;
  const reads = [];
  const open = () => {
    const store = createAccountPlaylistStore({ apiBase: base, cacheSnapshots: true, fetchImpl: async url => {
      if (url.endsWith('/playlist-shelf')) return response({ ok: true, data: { shelf: { revision: 1, items: [] } } });
      if (url.endsWith('/playlists')) return response({ ok: true, data: { playlists: [summary] } });
      reads.push(revision);
      if (offline) throw new TypeError('offline');
      return response({ ok: true, data: { playlist: { ...summary,
        tracks: [{ id: 'trk_loc_hidden', artist: 'Artist ' + revision }] } } });
    } });
    store.getState().setSubject('me');
    return store;
  };
  const read = store => store.getState().loadDetail('p', { reuse: true });
  const update = () => createBrowseSync({ base, subject: 'me', now: () => revision * 600_000,
    read: async () => ({ catalogRevision: revision, libraryRevision: 2 }) })();
  const store = open();
  await update();
  await store.getState().refresh();
  await read(store);
  await read(store);
  assert.deepEqual(reads, [1]);
  revision = 2;
  await update();
  const reloaded = open();
  assert.deepEqual(reads, [1]);
  offline = true;
  assert.equal((await read(reloaded)).songs[0].artist, 'Artist 1');
  offline = false;
  assert.equal((await read(reloaded)).songs[0].artist, 'Artist 2');
  assert.equal((await read(open())).songs[0].artist, 'Artist 2');
  assert.deepEqual(reads, [1, 2, 2]);
});

test('same playlist revision cannot let an earlier catalog response replace newer metadata after a local edit', async () => {
  const reads = [];
  const summary = { id: 'p', kind: 'regular', revision: 3 };
  const store = createAccountPlaylistStore({ fetchImpl: () => new Promise(resolve => reads.push(artist => {
    resolve(response({ ok: true, data: { playlist: { ...summary, tracks: [{ id: 'trk_loc_a', artist }] } } }));
  })) });
  store.getState().setSubject('me');
  store.setState({ playlists: [summary] });
  const pending = store.getState().loadDetail('p');
  store.getState().invalidateCatalog();
  const updated = store.getState().loadDetail('p', { reuse: true });
  assert.equal(reads.length, 2);
  reads[1]('Edited');
  await updated;
  reads[0]('Old');
  assert.equal((await pending).songs[0].artist, 'Edited');
  assert.equal(store.getState().details.p.songs[0].artist, 'Edited');
  assert.equal(reads.length, 2);
});

test('a stalled playlist read times out so an explicit retry can start a new request', async t => {
  const deadlines = [];
  t.mock.method(AbortSignal, 'timeout', ms => {
    assert.equal(ms, 10_000);
    const controller = new AbortController();
    deadlines.push(controller);
    return controller.signal;
  });
  let stall = true;
  const favorite = { id: 'fav', kind: 'favorite', revision: 1, tracks: [] };
  const store = createAccountPlaylistStore({ apiBase: '', fetchImpl: async (url, { signal }) => {
    if (stall) return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    return response({ ok: true, data: url.endsWith('/fav') ? { playlist: favorite } : { playlists: [favorite] } });
  } });
  store.getState().setSubject('member');

  const stalledIndex = store.getState().refresh();
  assert.strictEqual(store.getState().refresh(), stalledIndex);
  deadlines[0].abort();
  await assert.rejects(stalledIndex, /音乐库连接超时/u);
  assert.equal(store.getState().status, 'error');
  stall = false;
  await store.getState().refresh();
  assert.equal(store.getState().status, 'ready');

  stall = true;
  const stalledDetail = store.getState().loadDetail('fav');
  deadlines[2].abort();
  await assert.rejects(stalledDetail, /音乐库连接超时/u);
  assert.equal(store.getState().status, 'error');
  stall = false;
  await refreshAccountBrowsing({}, store);
  assert.equal(store.getState().status, 'ready');
  assert.equal(store.getState().details.fav.revision, 1);
});

test('an initially unavailable library recovers favorites on retry without creating playlists', async () => {
  let unavailable = true;
  const calls = [];
  const favorite = { id: 'fav', kind: 'favorite', name: '我的收藏', songCount: 11 };
  const store = createAccountPlaylistStore({ apiBase: '', fetchImpl: async (url, init) => {
    calls.push(init.method || 'GET');
    if (unavailable) return response({ ok: false }, 502);
    return url.endsWith('/playlist-shelf')
      ? response({ ok: true, data: { shelf: { revision: 3, items: [{ kind: 'member', id: 'fav' }] } } })
      : response({ ok: true, data: { playlists: [favorite, { id: 'p1', kind: 'regular', name: '测试' }] } });
  } });
  store.getState().setSubject('user-a');
  await assert.rejects(store.getState().refresh());
  assert.equal(store.getState().status, 'error');
  assert.equal(store.getState().error.status, 502);
  assert.deepEqual(store.getState().playlists, []);
  unavailable = false;
  await store.getState().refresh();
  assert.equal(store.getState().status, 'ready');
  assert.equal(store.getState().error, null);
  assert.equal(store.getState().playlists[0].id, 'fav');
  assert.equal(store.getState().playlists.length, 2);
  assert.equal(store.getState().shelf, null);
  assert.ok(calls.every(method => method === 'GET'));
});

test('account playlist requests include credentials and new local-session CSRF', async () => {
  useUIStore.setState((state) => ({ authSession: { ...state.authSession, csrfToken: 'local-csrf-test' } }));
  const calls = [];
  const store = createAccountPlaylistStore({
    apiBase: 'https://music.test',
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      if (url.endsWith('/playlist-shelf')) return response({ ok: true, data: { shelf: { revision: 0, items: [] } } });
      if (init.method === 'POST') return response({ ok: true, data: { playlist: { id: 'p1', kind: 'regular' }, shelf: { revision: 1, items: [] } } }, 201);
      return response({ ok: true, data: { playlists: [] } });
    },
  });
  store.getState().setSubject('user-a');
  await store.getState().refresh();
  await store.getState().createPlaylist({ name: '夜航' });
  assert.ok(calls.every((call) => call.init.credentials === 'include'));
  const write = calls.find((call) => call.init.method === 'POST');
  assert.equal(write.init.headers['X-Requested-With'], 'FlareTune');
  assert.equal(write.init.headers['X-CSRF-Token'], 'local-csrf-test');
  assert.equal(write.init.headers['Content-Type'], 'application/json');
});

test('a playlist snapshot request remains bound to its captured subject during account change', async () => {
  const originalAuth = useUIStore.getState().authSession;
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const snapshots = new Map();
  const base = 'https://account-isolation.example';
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: key => snapshots.get(key), setItem: (key, value) => snapshots.set(key, value),
  } });
  try {
    useUIStore.setState({ authSession: { authenticated: true, user: { accountId: 'member-b' } } });
    const headers = [];
    const store = createAccountPlaylistStore({ cacheSnapshots: true, apiBase: base, fetchImpl: async (_url, init) => {
      const expected = init.headers['X-FlareTune-Expected-Account'];
      headers.push(expected);
      return expected === 'member-b'
        ? response({ ok: true, data: { playlists: [{ id: 'private-b', kind: 'regular' }] } })
        : response({ ok: false, error: 'ACCOUNT_MISMATCH' }, 403);
    } });
    store.getState().setSubject('member-a');
    await assert.rejects(store.getState().refresh(), error => error.code === 'ACCOUNT_MISMATCH');
    assert.deepEqual(headers, ['member-a']);
    assert.deepEqual(store.getState().playlists, []);
    assert.equal(readBrowseSnapshot(base, 'member-a', 'playlists'), null);

    store.getState().setSubject('member-b');
    await store.getState().refresh();
    assert.equal(readBrowseSnapshot(base, 'member-b', 'playlists').playlists[0].id, 'private-b');
    assert.equal(readBrowseSnapshot(base, 'member-a', 'playlists'), null);
  } finally {
    useUIStore.setState({ authSession: originalAuth });
    if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage);
    else delete globalThis.localStorage;
  }
});

test('a new library revision waits for reads started after the sync probe', async () => {
  const pending = [];
  const store = createAccountPlaylistStore({ apiBase: '', fetchImpl: url => new Promise(resolve => {
    pending.push({ url, resolve });
  }) });
  const summary = revision => ({ id: 'fav', kind: 'favorite', revision });
  const list = revision => response({ ok: true, data: { playlists: [summary(revision)] } });
  const detail = revision => response({ ok: true, data: { playlist: { ...summary(revision), tracks: [] } } });
  const flush = () => new Promise(resolve => setImmediate(resolve));
  store.getState().setSubject('alpha');
  store.setState({ playlists: [summary(1)] });
  const oldList = store.getState().refresh();
  const oldDetail = store.getState().loadDetail('fav');
  let acknowledged = { catalogRevision: 1, libraryRevision: 1 };
  const check = createBrowseSync({ subject: 'alpha', read: () => ({ catalogRevision: 1, libraryRevision: 2 }),
    openSnapshot: () => acknowledged, saveSnapshot: value => { acknowledged = value; },
    refreshLibrary: () => refreshAccountBrowsing({ afterCurrent: true }, store) });
  const reconcile = check();
  assert.strictEqual(check(), reconcile);
  await flush();
  assert.equal(pending.length, 2);
  pending[0].resolve(list(1));
  await oldList;
  await flush();
  assert.equal(pending[2].url, '/api/account/playlists');
  assert.equal(acknowledged.libraryRevision, 1);
  pending[2].resolve(list(2));
  await flush();
  assert.equal(pending.length, 3, 'a pre-probe detail is still in flight');
  pending[1].resolve(detail(1));
  await oldDetail;
  await flush();
  assert.equal(pending[3].url, '/api/account/playlists/fav');
  assert.equal(acknowledged.libraryRevision, 1);
  pending[3].resolve(detail(2));
  await reconcile;
  assert.equal(acknowledged.libraryRevision, 2);
  assert.equal(store.getState().details.fav.revision, 2);
});

test('the account library stays ready when an explicit shelf request fails', async () => {
  const favorite = { id: 'fav', kind: 'favorite', name: '我喜欢' };
  const store = createAccountPlaylistStore({
    apiBase: '',
    fetchImpl: async (url) => url.endsWith('/playlist-shelf')
      ? response({ ok: false, error: 'MUSIC_STORAGE_UNAVAILABLE', message: '唱片架暂时不可用' }, 503)
      : response({ ok: true, data: { playlists: [favorite] } }),
  });
  store.getState().setSubject('user-a');

  await store.getState().refresh();
  await assert.rejects(store.getState().refreshShelf(), (error) => (
    error instanceof AccountPlaylistRequestError && error.code === 'MUSIC_STORAGE_UNAVAILABLE'
  ));

  assert.deepEqual(store.getState().playlists, [{ ...favorite, name: '我的收藏', description: '' }]);
  assert.equal(store.getState().shelf, null);
  assert.equal(store.getState().status, 'ready');
  assert.equal(store.getState().error.code, 'MUSIC_STORAGE_UNAVAILABLE');
});

test('legacy favorite names and descriptions are canonicalized in account list and detail', async () => {
  const legacyFavorite = { id: 'fav', kind: 'favorite', name: '我喜欢', description: '旧简介', revision: 3 };
  const regular = { id: 'regular', kind: 'regular', name: '我的歌单', description: '保留简介' };
  const store = createAccountPlaylistStore({
    apiBase: '',
    fetchImpl: async (url) => url.endsWith('/playlists/fav')
      ? response({ ok: true, data: { playlist: { ...legacyFavorite, tracks: [
        { id: 'trk_loc_one', title: 'Song One', mediaUrl: '/media/tracks/trk_loc_one', availability: { status: 'available' } },
      ] } } })
      : response({ ok: true, data: { playlists: [legacyFavorite, regular] } }),
  });
  store.getState().setSubject('user-a');

  await store.getState().refreshLists();
  const detail = await store.getState().loadDetail('fav');

  assert.deepEqual(store.getState().playlists, [
    { ...legacyFavorite, name: '我的收藏', description: '' },
    regular,
  ]);
  assert.equal(detail.name, '我的收藏');
  assert.equal(detail.description, '');
  assert.equal(detail.songs[0].id, 'trk_loc_one');
  assert.equal(detail.songs[0].audio_url, '/media/tracks/trk_loc_one');
  assert.deepEqual(store.getState().details.fav, detail);
});

test('subject changes clear account data immediately and late requests cannot overwrite the new subject', async () => {
  let resolveLists;
  const fetchImpl = (url) => {
    if (url.endsWith('/playlists')) return new Promise((resolve) => { resolveLists = resolve; });
    return Promise.resolve(response({ ok: true, data: { shelf: { revision: 0, items: [] } } }));
  };
  const store = createAccountPlaylistStore({ apiBase: '', fetchImpl });
  store.getState().setSubject('user-a');
  const pending = store.getState().refreshLists();
  store.setState({ playlists: [{ id: 'old' }], details: { old: { id: 'old' } }, shelf: { revision: 1 } });
  store.getState().setSubject('user-b');
  store.getState().setSubject(null);
  assert.deepEqual(store.getState().playlists, []);
  assert.deepEqual(store.getState().details, {});
  assert.equal(store.getState().shelf, null);
  resolveLists(response({ ok: true, data: { playlists: [{ id: 'late-a' }] } }));
  await assert.rejects(pending, isAccountPlaylistStaleError);
  assert.equal(store.getState().subject, null);
  assert.deepEqual(store.getState().playlists, []);
});

test('a late response from an earlier generation cannot flash after A switches away and back to A', async () => {
  let resolveOldLists;
  const store = createAccountPlaylistStore({
    apiBase: '',
    fetchImpl: (url) => url.endsWith('/playlists')
      ? new Promise((resolve) => { resolveOldLists = resolve; })
      : Promise.resolve(response({ ok: true, data: { shelf: { revision: 0, items: [] } } })),
  });
  store.getState().setSubject('user-a');
  const oldRequest = store.getState().refreshLists();
  store.getState().setSubject('user-b');
  store.getState().setSubject('user-a');
  resolveOldLists(response({ ok: true, data: { playlists: [{ id: 'old-generation' }] } }));
  await assert.rejects(oldRequest, isAccountPlaylistStaleError);
  assert.equal(store.getState().subject, 'user-a');
  assert.deepEqual(store.getState().playlists, []);
  assert.equal(store.getState().generation, 3);
});

test('store retains lists, details and shelf and exposes CRUD/song/shelf actions', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push([url, init.method]);
    if (url.endsWith('/playlist-shelf/visibility')) return response({ ok: true, data: { outcome: 'applied', shelf: { revision: 3, items: [] } } });
    if (url.endsWith('/playlist-shelf') && init.method === 'PUT') return response({ ok: true, data: { outcome: 'applied', shelf: { revision: 2, items: [] } } });
    if (url.endsWith('/playlist-shelf')) return response({ ok: true, data: { shelf: { revision: 1, items: [] } } });
    if (url.endsWith('/items') && init.method === 'DELETE') return response({ ok: true, data: { outcome: 'applied', playlist: { id: 'fav', revision: 2, tracks: [] } } });
    if (url.endsWith('/items') && init.method === 'PUT') return response({ ok: true, data: { outcome: 'applied', playlist: { id: 'fav', revision: 3, tracks: [] } } });
    if (url.endsWith('/items') && init.method === 'POST') return response({ ok: true, data: { outcome: 'noop', playlist: { id: 'fav', revision: 2, tracks: [] } } });
    if (url.endsWith('/playlists/fav') && init.method === 'GET') return response({ ok: true, data: { playlist: { id: 'fav', kind: 'favorite', revision: 1, tracks: [] } } });
    if (url.endsWith('/playlists/p1') && init.method === 'PATCH') return response({ ok: true, data: { outcome: 'applied', playlist: { id: 'p1', name: '新名', revision: 2 } } });
    if (url.endsWith('/playlists/p1') && init.method === 'DELETE') return response({ ok: true, data: { outcome: 'applied', deletedPlaylistId: 'p1', shelf: { revision: 4, items: [] } } });
    if (url.endsWith('/playlists') && init.method === 'POST') return response({ ok: true, data: { playlist: { id: 'p1', kind: 'regular' }, shelf: { revision: 1, items: [] } } }, 201);
    return response({ ok: true, data: { playlists: [{ id: 'fav', kind: 'favorite', revision: 1 }] } });
  };
  const store = createAccountPlaylistStore({ apiBase: '', fetchImpl });
  store.getState().setSubject('user-a');
  await store.getState().refresh();
  await store.getState().loadDetail('fav');
  await store.getState().createPlaylist({ name: 'A' });
  await store.getState().updatePlaylist('p1', { name: '新名', expectedRevision: 1 });
  await store.getState().addSongs([{ playlistId: 'fav', expectedRevision: 2 }], ['s1']);
  await store.getState().removeSong('fav', 's1', 2);
  await store.getState().replaceSongs('fav', ['s2'], 2);
  await store.getState().clearPlaylist('fav', 3);
  await store.getState().updateShelfOrder([], 1);
  await store.getState().deletePlaylist('p1', 0);
  assert.equal(store.getState().details.fav.id, 'fav');
  assert.equal(store.getState().shelf.revision, 4);
  assert.ok(calls.some(([url, method]) => url.endsWith('/playlists/fav/items') && method === 'POST'));
  assert.ok(calls.some(([url, method]) => url.endsWith('/playlists/fav/items') && method === 'DELETE'));
});

test('409 responses retain status, code and server conflict DTO', async () => {
  const store = createAccountPlaylistStore({
    apiBase: '',
    fetchImpl: async () => response({ ok: false, error: 'REVISION_CONFLICT', message: '已更新', data: { playlist: { revision: 2 } } }, 409),
  });
  store.getState().setSubject('user-a');
  await assert.rejects(store.getState().updatePlaylist('p1', { name: 'X', expectedRevision: 1 }), (error) => {
    assert.ok(error instanceof AccountPlaylistRequestError);
    assert.equal(error.status, 409);
    assert.equal(error.code, 'REVISION_CONFLICT');
    assert.equal(error.data.playlist.revision, 2);
    return true;
  });
  assert.equal(store.getState().error.status, 409);
});

test('batch add failures reject with the result-level CAS error instead of reporting success', async () => {
  const store = createAccountPlaylistStore({
    apiBase: '',
    fetchImpl: async (url, init) => {
      if (url.endsWith('/items') && init.method === 'POST') {
        return response({ ok: false, error: 'REVISION_CONFLICT', data: { playlist: { revision: 2 } } }, 409);
      }
      if (url.endsWith('/playlists/fav')) return response({ ok: true, data: { playlist: { id: 'fav', revision: 2, songs: [] } } });
      return response({ ok: true, data: { playlists: [{ id: 'fav', revision: 2 }] } });
    },
  });
  store.getState().setSubject('user-a');
  await assert.rejects(
    store.getState().addSongs([{ playlistId: 'fav', expectedRevision: 1 }], ['s1']),
    (error) => error instanceof AccountPlaylistRequestError
      && error.status === 409
      && error.code === 'REVISION_CONFLICT'
      && error.data.results[0].revision === 2,
  );
});

test('a successful batch add remains successful when the authoritative refresh fails', async () => {
  const store = createAccountPlaylistStore({
    apiBase: '',
    fetchImpl: async (url, init) => {
      if (url.endsWith('/items') && init.method === 'POST') {
        return response({ ok: true, data: { outcome: 'applied', playlist: { id: 'fav', revision: 2 } } });
      }
      return response({ ok: false, error: 'MUSIC_STORAGE_UNAVAILABLE', message: '暂时不可用' }, 503);
    },
  });
  store.getState().setSubject('user-a');
  const result = await store.getState().addSongs([{ playlistId: 'fav', expectedRevision: 1 }], ['s1']);
  assert.equal(result.outcome, 'applied');
  assert.equal(result.refreshFailed, true);
});

test('a complete add receipt updates its own playlist without reading lists or details again', async () => {
  const calls = [];
  const store = createAccountPlaylistStore({ apiBase: '', fetchImpl: async (url, init) => {
    calls.push([url, init.method]);
    return response({ ok: true, data: { outcome: 'applied', addedTrackIds: ['song'], playlist: {
      id: 'fav', kind: 'favorite', revision: 2, songCount: 1, tracks: [{ id: 'song', title: 'Local song' }],
    } } });
  } });
  store.getState().setSubject('user-a');
  const result = await store.getState().addSongs([{ playlistId: 'fav', expectedRevision: 1 }], ['song']);
  assert.equal(result.outcome, 'applied');
  assert.deepEqual(calls, [['/api/account/playlists/fav/items', 'POST']]);
  assert.equal(store.getState().playlists[0].songCount, 1);
  assert.deepEqual(store.getState().details.fav.songs.map(song => song.id), ['song']);
});

test('authoritative list refresh removes cached details for playlists deleted elsewhere', async () => {
  const store = createAccountPlaylistStore({
    apiBase: '',
    fetchImpl: async (url) => url.endsWith('/playlist-shelf')
      ? response({ ok: true, data: { shelf: { revision: 2, items: [] } } })
      : response({ ok: true, data: { playlists: [{ id: 'fav', kind: 'favorite' }] } }),
  });
  store.getState().setSubject('user-a');
  store.setState({
    playlists: [{ id: 'fav', kind: 'favorite' }, { id: 'deleted', kind: 'regular' }],
    details: { fav: { id: 'fav' }, deleted: { id: 'deleted' } },
  });

  await store.getState().refresh();

  assert.deepEqual(Object.keys(store.getState().details), ['fav']);
  assert.equal(store.getState().details.deleted, undefined);
});

test('a late detail response cannot restore a playlist removed by an authoritative refresh', async () => {
  let resolveDetail;
  const store = createAccountPlaylistStore({
    apiBase: '',
    fetchImpl: async (url) => {
      if (url.endsWith('/playlists/deleted')) return new Promise((resolve) => { resolveDetail = resolve; });
      return response({ ok: true, data: { playlists: [{ id: 'fav', kind: 'favorite' }] } });
    },
  });
  store.getState().setSubject('user-a');
  store.setState({ playlists: [{ id: 'fav' }, { id: 'deleted' }] });
  const pendingDetail = store.getState().loadDetail('deleted');
  await store.getState().refreshLists();
  resolveDetail(response({ ok: true, data: { playlist: { id: 'deleted', songs: [] } } }));
  await pendingDetail;

  assert.equal(store.getState().details.deleted, undefined);
});

test('a pending read cannot replace a newer playlist write or its track order', async () => {
  let finishList;
  let finishDetail;
  const summary = { id: 'p1', kind: 'regular', revision: 1, name: 'Before' };
  const updated = { ...summary, revision: 2, name: 'After', tracks: [{ id: 'trk_loc_fixture' }] };
  const store = createAccountPlaylistStore({ apiBase: '', fetchImpl: async (url, init) => {
    if (init.method === 'PUT') {
      assert.deepEqual(JSON.parse(init.body), { name: 'After', trackIds: ['trk_loc_fixture'], expectedRevision: 1 });
      return response({ ok: true, data: { playlist: updated } });
    }
    return new Promise(resolve => {
      if (url.endsWith('/playlists')) finishList = resolve;
      else finishDetail = resolve;
    });
  } });
  store.getState().setSubject('user-a');
  store.setState({ playlists: [summary] });
  const staleList = store.getState().refreshLists();
  const staleDetail = store.getState().loadDetail('p1');
  await store.getState().replaceSongs('p1', ['trk_loc_fixture'], 1, { name: 'After' });
  finishList(response({ ok: true, data: { playlists: [summary] } }));
  finishDetail(response({ ok: true, data: { playlist: { ...summary, tracks: [] } } }));
  await Promise.all([staleList, staleDetail]);
  assert.equal(store.getState().playlists[0].name, 'After');
  assert.equal(store.getState().details.p1.revision, 2);
  assert.deepEqual(store.getState().details.p1.songs.map(song => song.id), ['trk_loc_fixture']);
});

test('a late successful write rejects as stale instead of returning toastable success', async () => {
  let resolveWrite;
  const store = createAccountPlaylistStore({
    apiBase: '',
    fetchImpl: () => new Promise((resolve) => { resolveWrite = resolve; }),
  });
  store.getState().setSubject('user-a');
  const pending = store.getState().createPlaylist({ name: 'A 的歌单' });
  store.getState().setSubject('user-b');
  store.getState().setSubject(null);
  resolveWrite(response({
    ok: true,
    data: { outcome: 'applied', playlist: { id: 'late-a', name: 'A 的歌单' }, shelf: { revision: 1, items: [] } },
  }, 201));

  await assert.rejects(pending, (error) => isAccountPlaylistStaleError(error) && error.code === 'STALE_ACCOUNT_CONTEXT');
  assert.equal(store.getState().subject, null);
  assert.deepEqual(store.getState().playlists, []);
});

test('failed shelf writes retain the authoritative shelf while exposing a retryable error', async () => {
  const store = createAccountPlaylistStore({
    apiBase: '',
    fetchImpl: async () => response({ ok: false, error: 'MUSIC_STORAGE_UNAVAILABLE', message: '暂时不可用' }, 503),
  });
  store.getState().setSubject('user-a');
  const shelf = { revision: 7, items: [{ kind: 'member', id: 'p1' }] };
  store.setState({ shelf });

  await assert.rejects(
    store.getState().updateShelfOrder([{ kind: 'member', id: 'p1' }], 7),
    (error) => error instanceof AccountPlaylistRequestError && error.status === 503,
  );
  assert.equal(store.getState().shelf, shelf);
  assert.equal(store.getState().error.status, 503);
});

test('favorite detail storage failures make the account state observable and retryable', async () => {
  let fail = true;
  const store = createAccountPlaylistStore({
    apiBase: '',
    fetchImpl: async (url) => {
      if (url.endsWith('/api/account/playlists')) {
        return response({ ok: true, data: { playlists: [{ id: 'fav', kind: 'favorite', name: '我喜欢' }] } });
      }
      if (url.endsWith('/api/account/playlist-shelf')) {
        return response({ ok: true, data: { shelf: { revision: 0, items: [] } } });
      }
      return fail
        ? response({ ok: false, error: 'MUSIC_STORAGE_UNAVAILABLE', message: '暂时不可用' }, 503)
        : response({ ok: true, data: { playlist: { id: 'fav', kind: 'favorite', name: '我喜欢', songs: [], revision: 0 } } });
    },
  });
  store.getState().setSubject('user-a');
  store.setState({ status: 'ready', playlists: [{ id: 'fav', kind: 'favorite', name: '我喜欢' }] });

  await assert.rejects(store.getState().loadDetail('fav'));
  assert.equal(store.getState().status, 'error');
  assert.equal(store.getState().error.code, 'MUSIC_STORAGE_UNAVAILABLE');
  assert.equal(store.getState().details.fav, undefined);

  fail = false;
  await store.getState().refresh();
  await store.getState().loadDetail('fav');
  assert.equal(store.getState().status, 'ready');
  assert.equal(store.getState().error, null);
  assert.equal(store.getState().details.fav.name, '我的收藏');
});
