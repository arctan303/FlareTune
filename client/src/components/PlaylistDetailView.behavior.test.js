import test from 'node:test';
import assert from 'node:assert/strict';
import { createBackgroundModuleHarness } from '../test/fullscreenBackgroundHarness.js';
import { isPlayableSong } from '../utils.js';
import { playlistSongView } from '../utils/playlistSongView.js';

const flatten = tree => {
  if (!tree || typeof tree !== 'object') return [];
  const p = tree.props || {};
  const extra = [p.topRight, p.cover, p.titleNode, p.subtitleNode, p.metaNode, p.actions, p.mainHeader, p.children];
  return [tree, ...extra.flat(Infinity).flatMap(flatten)];
};
const ids = list => Array.from(list, song => song.id);
const song = { title: '夜曲', artist: '周杰伦', artists: [{ name: 'Jay Chou' }], album: 'November', audio_url: '/a' };
const songs = [
  { ...song, id: 'local', source: 'local', duration: 200 },
  { ...song, id: 'trk_youtube_legacy', duration: 130 },
  { ...song, id: 'missing', source: 'youtube', audio_url: '' },
  { ...song, id: 'remote', source: 'youtube', artist: 'Collaboration', duration: 150 },
  { ...song, id: 'other', source: 'kg', album: 'Live' },
];

function detail(kind = 'regular', mutations = {}, catalogSongs = songs) {
  const calls = [], origins = [];
  const capture = (options, ...args) => {
    origins.push(options?.origin && [options.origin.kind, options.origin.id, options.origin.title]);
    calls.push(args);
  };
  const props = {
    isViewingPlaylist: true, isPersonalPlaylist: true, playlistInfo: {}, playlistSongs: catalogSongs,
    playlist: { id: 'p', name: 'My mix', kind, source: 'member', revision: 7, songCount: catalogSongs.length },
    currentSong: catalogSongs[1], isPlaying: true, isSongLiked: s => s.id === 'local',
    onPlaySong: (track, list, options) => capture(options, 'play', track.id, ids(list)),
  };
  const player = { playbackCollectionKey: 'playlist:member:p', playlist: catalogSongs.filter(isPlayableSong),
    togglePlay: () => calls.push(['toggle']) };
  const store = {
    removeSongs: async (id, tracks, rev) => calls.push(['delete', id, [...tracks], rev]),
    replaceSongs: async (id, tracks, rev, edits) => calls.push(['save', id, [...tracks], rev, { ...edits }]),
    loadDetail: async id => calls.push(['reload', id]),
    ...mutations,
  };
  const harness = createBackgroundModuleHarness({
    file: new URL('./PlaylistDetailView.jsx', import.meta.url),
    modules: {
      '../i18n/index.js': { t: value => value }, 'lucide-react': {},
      './PlaylistEditableTracks.jsx': 'editor',
      './PageBackButton.jsx': 'back', './PlaylistCover': 'cover', './TrackRow': 'track', './UserImageEditor.jsx': 'image-editor',
      './catalog/CollectionDetailPage.jsx': 'collection-detail-page',
      './catalog/BatchSongBar.jsx': 'batch', './catalog/DetailMoreMenu.jsx': 'menu',
      './ArtistSourceFilterButton.jsx': 'source-filter',
      '../utils/catalogIdentity.js': { sourceLabel: value => value },
      './catalog/ActionCircleButton.jsx': 'action-btn',
      './PlaylistDetailSupport.jsx': { cleanPlaylistDescription: value => value, PendingPlaylistDetail: 'pending', PlaylistDescriptionDrawer: 'description' },
      '../accountPlaylists.js': { accountPlaylistsStore: { getState: () => store } },
      '../services/playerActions.js': { enqueueWithFeedback: (list, _event, options) => capture(options, 'enqueue', ids(list)),
        playShuffledWithFeedback: (list, _event, options) => capture(options, 'shuffle', ids(list)) },
      '../store/usePlayerStore.js': { usePlayerStore: Object.assign(fn => fn(player), { getState: () => player }) },
      '../store/useUIStore.js': { showToast() {} }, '../utils.js': { isPlayableSong },
      '../constants/roamLanguages.js': { localizeLibraryPlaylist: (playlist, info) => ({ playlist, info }) },
    },
    globals: { window: { confirm: () => true, addEventListener() {}, removeEventListener() {} } },
  });
  const all = type => flatten(harness.render(props)).filter(node => node.type === type).map(node => node.props);
  const button = label => all('button').find(btn => btn['aria-label'] === label) || all('action-btn').find(btn => btn.label === label);
  const rootItems = () => all('menu').flatMap(menu => menu.items).filter(Boolean);
  const item = key => {
    for (const entry of rootItems()) {
      if (entry.key === key) return entry;
      if (Array.isArray(entry.submenuItems)) {
        const nested = entry.submenuItems.find(sub => sub?.key === key);
        if (nested) return nested;
      }
    }
    return undefined;
  };
  const filter = () => item('source')?.submenuItems?.filter(option => option?.key?.startsWith('source-')) || [];
  const sortItem = key => item('sort')?.submenuItems?.find(option => option?.key === `sort-${key}`);
  return { props, all, calls, origins, rootItems, item, button, filter, sortItem, unmount: harness.unmount };
}

test('ordinary FT playlists keep editing and favorites stay read-only for details, with compact root menu and grouped submenus', () => {
  for (const kind of ['regular', 'favorite']) {
    const view = detail(kind);
    assert.equal(Boolean(view.item('edit')), kind === 'regular');
    assert.equal(view.item('sync'), undefined);
    for (const included of ['play', 'shuffle', 'select', 'enqueue', 'sort', 'source']) {
      assert.ok(view.rootItems().some(entry => entry.key === included), `expected ${included} on root menu`);
    }
    assert.equal(view.rootItems().some(entry => entry.key.startsWith('sort-') || entry.key.startsWith('source-')), false,
      'sort/source radio options must stay inside secondary submenus');
    assert.ok(view.item('sort').submenuItems.some(sub => sub.key === 'sort-reverse'));
    assert.ok(view.item('source').submenuItems.some(sub => sub.key === 'source-youtube'));
    assert.equal(view.all('action-btn').filter(btn => btn.label === '多选').length, 0);
    assert.equal(view.all('source-filter').length, 0);
    view.unmount();
  }
});

test('500 mixed songs remain distinct, searchable by credits, and keep their stored order', () => {
  const full = Array.from({ length: 500 }, (_, i) => ({ ...songs[i % 5], source: i % 5 === 1 ? 'youtube' : songs[i % 5].source, id: i }));
  const view = playlistSongView(full, { query: '夜曲 ＪＡＹ NovEMBER', source: 'youtube', sort: 'duration' });
  assert.deepEqual(view.sources, ['local', 'kg', 'youtube']);
  assert.equal(view.visible.length, 300);
  assert.equal(view.playable.length, 200);
  assert.equal(view.playable[0].id, 3);
  assert.deepEqual(ids(full), Array.from({ length: 500 }, (_, i) => i));
  assert.equal(playlistSongView(full, { query: '周杰伦' }).visible.length, 400);
  const emptied = playlistSongView(songs.slice(0, 1), { source: 'youtube' });
  assert.deepEqual(emptied.visible, []);
  assert.deepEqual(emptied.sources, ['local', 'youtube']);
});

test('play, shuffle, enqueue and row click use the visible playable queue, even if a larger queue is active', () => {
  const { all, calls, origins, item, button, sortItem, unmount } = detail();
  item('source-youtube').onClick();
  button('在歌单中搜索').onClick();
  all('input')[0].onChange({ target: { value: 'jay november' } });
  sortItem('reverse').onClick();
  assert.equal(sortItem('reverse').checked, true);
  const rows = all('track');
  assert.deepEqual(rows.map(row => row.song.id), ['remote', 'missing', 'trk_youtube_legacy']);
  const expected = ['remote', 'trk_youtube_legacy'];
  button('播放全部歌曲').onClick();
  button('随机播放').onClick();
  item('enqueue').onClick();
  rows[2].playSong(rows[2].song, rows[2].songs);
  assert.deepEqual(calls, [['play', 'remote', expected], ['shuffle', expected], ['enqueue', expected], ['play', 'trk_youtube_legacy', expected]]);
  assert.deepEqual(origins, Array.from({ length: 4 }, () => ['playlist', 'p', 'My mix']));
  all('input')[0].onChange({ target: { value: 'no matches' } });
  assert.equal(all('track').length, 0);
  assert.equal(item('play'), undefined);
  assert.equal(item('select'), undefined);
  all('input')[0].onChange({ target: { value: '' } });
  assert.equal(all('track').length, 3);
  unmount();
});

test('favorite multi-select prunes hidden selections and removes unavailable songs by ID with the displayed revision', async () => {
  const { all, calls, item, button, unmount } = detail('favorite');
  assert.equal(item('edit'), undefined);
  assert.equal(item('delete'), undefined);
  item('select').onClick();
  assert.equal(item('select').label, '退出多选');
  all('batch')[0].onToggleSelectAll();
  item('source-youtube').onClick();
  button('在歌单中搜索').onClick();
  all('input')[0].onChange({ target: { value: '周杰伦' } });
  const batch = all('batch')[0];
  assert.deepEqual([...batch.selectedIds], ['trk_youtube_legacy', 'missing']);
  assert.equal(await batch.onDestructiveAction(batch.songs), true);
  assert.deepEqual(calls, [['delete', 'p', ['trk_youtube_legacy', 'missing'], 7]]);
  assert.equal(all('batch').length, 0);
  unmount();
});

test('the regular playlist draft always uses complete membership, keeps unavailable IDs and can be cancelled', async () => {
  const { all, calls, item, button, props, unmount } = detail();
  item('source-local').onClick();
  item('edit').onClick();
  assert.deepEqual(ids(all('editor')[0].songs), ids(songs));
  all('editor')[0].onRemoveSong('local');
  button('取消编辑').onClick();
  assert.deepEqual(calls, []);
  assert.equal(all('track').length, 1);
  item('edit').onClick();
  all('input')[0].onChange({ target: { value: 'Renamed' } });
  all('editor')[0].onRemoveSong('local');
  await button('保存歌单修改').onClick();
  assert.deepEqual(calls, [['save', 'p', ids(songs.slice(1)), 7, { name: 'Renamed', description: '' }]]);
  unmount();
});

test('a stale removal refreshes membership once without reapplying the delete or carrying filters across details', async () => {
  let deletes = 0;
  const { all, calls, item, props, unmount } = detail('regular', {
    removeSongs: async () => { deletes++; throw Object.assign(new Error('conflict'), { status: 409 }); },
  });
  item('source-local').onClick();
  const row = all('track')[0];
  assert.equal(await row.onRemove(row.song), false);
  assert.equal(deletes, 1);
  assert.deepEqual(calls, [['reload', 'p']]);
  props.playlist = { ...props.playlist, id: 'other' };
  assert.equal(all('track').length, songs.length);
  unmount();
});

test('the playlist top-bar search clears and closes with Escape while composing, and the filter menu reports its checked state', () => {
  const { all, button, item, unmount } = detail();
  button('在歌单中搜索').onClick();
  all('input')[0].onChange({ target: { value: '周杰伦' } });
  assert.equal(all('track').length, 4);
  all('input')[0].onKeyDown({ key: 'Escape', nativeEvent: { isComposing: true }, stopPropagation() {} });
  assert.equal(all('input').length, 1);
  assert.equal(all('track').length, 4);
  all('input')[0].onKeyDown({ key: 'Escape', nativeEvent: {}, stopPropagation() {} });
  assert.equal(all('input').length, 0);
  assert.ok(button('在歌单中搜索'));
  assert.equal(all('track').length, songs.length);
  assert.equal(item('source-all').checked, true);
  item('source-youtube').onClick();
  assert.equal(item('source-youtube').checked, true);
  assert.deepEqual(all('track').map(row => row.song.id), ['trk_youtube_legacy', 'missing', 'remote']);
  item('source-all').onClick();
  assert.equal(item('source-all').checked, true);
  unmount();
});

test('playlist detail row source labels follow mixed visible sources instead of only playable rows', () => {
  const base = { title: '夜曲', artist: '周杰伦', album: 'November', audio_url: '/a', duration: 200 };
  const mixed = detail('regular', {}, [
    { ...base, id: 'local-a', source: 'local' },
    { ...base, id: 'remote-unavailable', source: 'youtube', audio_url: '' },
  ]);
  const mixedRows = mixed.all('track');
  assert.equal(mixedRows.length, 2);
  assert.ok(mixedRows.every(row => row.showTrackSource === true), 'mixed visible list keeps source labels even when only local rows play');
  mixed.unmount();
  const single = detail('regular', {}, [
    { ...base, id: 'local-a', source: 'local' },
    { ...base, id: 'local-b', source: 'local' },
  ]);
  const singleRows = single.all('track');
  assert.ok(singleRows.length > 0);
  assert.ok(singleRows.every(row => row.showTrackSource === false), 'single-source playlist hides source labels');
  single.unmount();
});
