import test from 'node:test';
import assert from 'node:assert/strict';
import { createBackgroundModuleHarness, flushBackgroundAsync } from '../test/fullscreenBackgroundHarness.js';

function fixture() {
  const listeners = new Map();
  const store = initial => ({
    value: initial,
    getState() { return this.value; },
    setState(update) { Object.assign(this.value, update(this.value)); },
  });
  const song = { id: 'trk_loc_one', artist: 'Old', audio_url: '/audio/local', queuePosition: 10 };
  const calls = [], pins = [];
  const ui = store({ authSession: { authenticated: true, user: { accountId: 'a' }, csrfToken: 'csrf' },
    isViewingPlaylist: true, playlistSongs: [song] });
  const player = store({ currentSong: song, playlist: [song, { id: 'yt:unregistered' }] });
  const lists = store({ subject: 'a', invalidations: [], invalidateCatalog(value) { this.invalidations.push(value); }, details: { one: { songs: [song] } } });
  const harness = createBackgroundModuleHarness({
    file: new URL('./useCatalogIdentitySync.js', import.meta.url), exportName: 'useCatalogIdentitySync',
    render: module => module.useCatalogIdentitySync('a', 'csrf'),
    modules: {
      '../store/usePlayerStore.js': { usePlayerStore: player },
      '../store/useUIStore.js': { useUIStore: ui },
      '../store/usePlayStatsStore.js': { usePlayStatsStore: store({ patchSongMetadata() {} }) },
      '../accountPlaylists.js': { accountPlaylistsStore: lists },
      '../personalLibrary.js': { personalLibraryStore: store({ subject: 'a', status: 'ready', refresh: async () => pins.push(1) }) },
      '../resolveSongs.js': { resolveSongs: (ids, options) => new Promise(resolve => calls.push({ ids, options, resolve })) },
      '../services/accountBrowseSync.js': { CATALOG_REVISION_EVENT: 'revision' },
      '../services/apiBase.js': { getApiBaseUrl: () => 'base' },
    },
    globals: { AbortController, AbortSignal, window: {
      addEventListener: (type, listener) => listeners.set(type, listener),
      removeEventListener: type => listeners.delete(type),
    } },
  });
  harness.render();
  const emit = (type, detail) => listeners.get(type)({ type, detail });
  return { ui, player, lists, calls, pins, emit, unmount: harness.unmount };
}

test('catalog metadata refresh deduplicates active references and cannot replace recording or queue context', async () => {
  const f = fixture();
  f.emit('revision', { subject: 'other', base: 'base', changed: true });
  f.emit('revision', { subject: 'a', base: 'base', changed: false });
  assert.equal(f.calls.length, 0);
  assert.deepEqual(f.lists.value.invalidations, []);
  f.emit('revision', { subject: 'a', base: 'base', changed: true, revision: 9 });
  assert.deepEqual(f.lists.value.invalidations, [9]);
  assert.deepEqual([...f.calls[0].ids], ['trk_loc_one']);
  assert.equal(f.calls[0].options.expectedAccountId, 'a');
  assert.equal(f.pins.length, 1);
  f.calls[0].resolve({ songs: [{ id: 'trk_loc_one', artist: 'New', audio_url: '/different', queuePosition: 99 }] });
  await flushBackgroundAsync();
  for (const song of [f.player.value.currentSong, f.player.value.playlist[0], f.ui.value.playlistSongs[0], f.lists.value.details.one.songs[0]]) {
    assert.equal(song.artist, 'New');
    assert.equal(song.audio_url, '/audio/local');
    assert.equal(song.queuePosition, 10);
  }
  f.unmount();
});

test('a stale lookup cannot overwrite a newer edit or another account', async () => {
  const f = fixture();
  const update = 'flaretune:catalog-song-updated';
  f.emit(update, { identityChanged: true });
  f.emit(update, { id: 'trk_loc_one', artist: 'Manual' });
  assert.equal(f.calls[0].options.signal.aborted, true);
  f.calls[0].resolve({ songs: [{ id: 'trk_loc_one', artist: 'Stale' }] });
  await flushBackgroundAsync();
  assert.equal(f.player.value.currentSong.artist, 'Manual');
  f.emit(update, { identityChanged: true });
  f.ui.value.authSession.user.accountId = 'b';
  f.calls[1].resolve({ songs: [{ id: 'trk_loc_one', artist: 'Stale' }] });
  await flushBackgroundAsync();
  assert.equal(f.player.value.currentSong.artist, 'Manual');
  f.unmount();
});

test('removal disables edits immediately and refreshes display metadata without stopping playback', async () => {
  const f = fixture();
  f.emit('flaretune:catalog-song-updated', { removedId: 'trk_loc_one', identityChanged: true });
  assert.equal(f.player.value.currentSong.cataloged, false);
  assert.equal(f.ui.value.playlistSongs[0].cataloged, false);
  assert.equal(f.lists.value.details.one.songs[0].cataloged, false);
  f.calls[0].resolve({ songs: [{ id: 'trk_loc_one', artist: 'Original', cataloged: false }] });
  await flushBackgroundAsync();
  assert.equal(f.player.value.currentSong.artist, 'Original');
  assert.equal(f.player.value.currentSong.audio_url, '/audio/local');
  assert.equal(f.player.value.currentSong.queuePosition, 10);
  f.unmount();
});
