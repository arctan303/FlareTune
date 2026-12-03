import assert from 'node:assert/strict';
import test from 'node:test';
import { createPersonalLibraryStore, libraryItemKey, libraryShelfEntries } from './personalLibrary.js';
import { getPlaylistCoverUrls } from './utils/playlistCover.js';

const album = { kind: 'album', source: 'youtube', id: 'alb_youtube_MPREb_sample', title: 'Sample', subtitle: 'Artist' };
const artist = { kind: 'artist', source: 'local', id: 'art_loc_sample', title: 'Artist' };
const favorite = { kind: 'playlist', source: 'local', id: 'favorite-id', title: 'Favorites', playlistKind: 'favorite', songCount: 12 };
const actor = id => ({ user: { accountId: id }, csrfToken: `csrf-${id}` });

test('a read started before a confirmed pin cannot replace the newer library ordering', async () => {
  let finishRead;
  const calls = [];
  const store = createPersonalLibraryStore((path, options) => {
    calls.push({ path, options });
    if (options.method === 'PUT') return Promise.resolve({ revision: 2, items: [favorite, album] });
    return new Promise(resolve => { finishRead = resolve; });
  });
  store.getState().setSubject('member');
  const read = store.getState().refresh();
  assert.equal(store.getState().refresh(), read, 'simultaneous views share a single read');
  await store.getState().save({ action: 'add', item: album }, actor('member'));
  finishRead({ revision: 1, items: [favorite] });
  await read;
  assert.deepEqual(store.getState().data.items, [favorite, album]);
  assert.equal(calls[1].path, 'account/library');
  assert.equal(calls[1].options.csrfToken, 'csrf-member');
  assert.equal(calls[1].options.expectedAccountId, 'member');
});

test('switching away and back invalidates old requests and hides the previous member library', async () => {
  let rejectWrite;
  const store = createPersonalLibraryStore((_path, options) => options.method === 'PUT'
    ? new Promise((_resolve, reject) => { rejectWrite = reject; }) : Promise.resolve({ revision: 1, items: [favorite] }));
  store.getState().setSubject('one');
  await store.getState().refresh();
  const write = store.getState().save({ action: 'add', item: artist }, actor('one'));
  store.getState().setSubject('two');
  assert.equal(store.getState().data, null);
  await assert.rejects(store.getState().save({ action: 'add', item: artist }, actor('one')), { name: 'AbortError' });
  store.getState().setSubject('one');
  rejectWrite(Object.assign(new Error('Wrapped network abort'), { status: 0 }));
  await assert.rejects(write, { name: 'AbortError' });
  assert.equal(store.getState().data, null);
});

test('a playlist membership change supersedes a pending library read even at the same revision', async () => {
  const pending = [];
  const created = { kind: 'playlist', source: 'local', id: 'new-playlist', title: 'New playlist' };
  const store = createPersonalLibraryStore((_path, { signal }) => new Promise(resolve => pending.push({ signal, resolve })));
  store.getState().setSubject('member');
  const first = store.getState().refresh();
  const afterCreate = store.getState().refresh({ fresh: true });
  assert.equal(pending.length, 2);
  assert.equal(pending[0].signal.aborted, true);

  pending[1].resolve({ revision: 0, items: [favorite, created] });
  await afterCreate;
  pending[0].resolve({ revision: 0, items: [favorite] });
  await assert.rejects(first, { name: 'AbortError' });
  assert.deepEqual(store.getState().data.items, [favorite, created]);
});

test('a known authorization failure clears the account snapshot and retires older requests', async () => {
  let resumedRead;
  let reads = 0;
  const store = createPersonalLibraryStore((_path, { method }) => {
    if (method === 'PUT') return Promise.reject(Object.assign(new Error('Signed out'), { status: 401 }));
    if (++reads === 1) return Promise.resolve({ revision: 1, items: [favorite, album] });
    return new Promise(resolve => { resumedRead = resolve; });
  });
  store.getState().setSubject('member');
  await store.getState().refresh();
  const read = store.getState().refresh();
  await assert.rejects(store.getState().save({ action: 'remove', item: album }, actor('member')), { status: 401 });
  assert.equal(store.getState().data, null);
  assert.equal(store.getState().status, 'error');
  resumedRead({ revision: 1, items: [favorite, album] });
  await assert.rejects(read, { name: 'AbortError' });
  assert.equal(store.getState().data, null);
});

test('rendered shelf preserves mixed server order and projects the existing Favorites card', () => {
  const shelf = libraryShelfEntries({ items: [album, favorite, artist] }, []);
  assert.deepEqual(shelf.map(item => item.libraryRef.kind), ['album', 'playlist', 'artist']);
  assert.equal(shelf[0].artist, 'Artist');
  assert.equal(shelf[1].kind, 'favorite');
  assert.equal(shelf[1].songCount, 12);
  assert.equal(shelf[1].source, 'member');
  assert.equal(shelf[1].libraryRef.source, 'local');
  assert.equal(libraryItemKey(shelf[2].libraryRef), libraryItemKey(artist));
});

test('a playlist shelf renders its track cover without loading playlist detail', () => {
  const preview = '/media/covers/youtube?url=https%3A%2F%2Fi.ytimg.com%2Ffixture.webp';
  const playlist = { kind: 'playlist', source: 'local', id: 'regular-id', title: 'Mix', songCount: 1, previewCovers: [preview] };
  const data = { items: [playlist] };
  assert.deepEqual(getPlaylistCoverUrls(libraryShelfEntries(data, [])[0]), [preview]);
  const custom = '/api/account/images/playlist-cover';
  assert.deepEqual(getPlaylistCoverUrls(libraryShelfEntries({ items: [{ ...playlist, coverUrl: custom }] }, [])[0]), [custom]);
});
