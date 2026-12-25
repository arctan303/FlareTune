import assert from 'node:assert/strict';
import test from 'node:test';
import * as musicSources from '../services/musicSources.js';
import { createBackgroundModuleHarness, flushBackgroundAsync } from '../test/fullscreenBackgroundHarness.js';
import { libraryEntityReference } from '../personalLibrary.js';

const GROUP_ID = 'art_grp_123e4567-e89b-42d3-a456-426614174000';
const nodes = tree => tree && typeof tree === 'object'
  ? [tree, ...(tree.props?.children || []).flat(Infinity).flatMap(nodes)] : [];
const text = node => typeof node === 'string' ? node
  : (node?.props?.children || []).flat(Infinity).map(text).join('');

const localMember = { id: 'art_loc_jay', source: 'local', sourceId: 'jay', name: '周杰伦', coverUrl: null, thumbnailUrl: null, position: 0 };
const kugouMember = { id: 'art_kugou_9', source: 'kugou', sourceId: '9', name: '周杰伦', coverUrl: null, thumbnailUrl: null, position: 1 };
const groupRecord = {
  id: GROUP_ID, name: '周杰伦', aliases: ['周董'], coverUrl: null,
  sources: ['local', 'kugou'], members: [localMember, kugouMember],
};
const localSong = { id: 'trk_loc_1', source: 'local', title: 'Local Song', artist: '周杰伦' };
const kugouSong = { id: 'trk_kugou_1', source: 'kugou', title: 'KuGou Song', artist: '周杰伦' };
const kugouSong2 = { id: 'trk_kugou_2', source: 'kugou', title: 'Second KuGou Song', artist: '周杰伦' };

const groupProfile = (songs, extra = {}) => ({
  id: GROUP_ID, name: '周杰伦', coverUrl: null, aliases: ['周董'], canonicalArtistId: GROUP_ID,
  canonicalSource: null, merged: true, sources: ['local', 'kugou'],
  members: [localMember, kugouMember], songs, albums: [], ...extra,
});

function groupFixture(options = {}) {
  const requests = [], navigations = [], replacements = [], invalidations = [], events = [];
  const useUIStore = Object.assign(
    selector => selector({ authSession: { authenticated: true, user: { accountId: 'member-a' } } }),
    { getState: () => ({ openArtistDrawer: artist => navigations.push({ ...artist }) }) },
  );
  class CustomEvent { constructor(type, init) { this.type = type; this.detail = init?.detail; } }
  const fixture = createBackgroundModuleHarness({ file: new URL('./ArtistDetailView.jsx', import.meta.url),
    modules: {
      '../services/musicSources.js': musicSources,
      '../i18n/index.js': { t: value => value },
      'lucide-react': { CheckSquare: 'icon', FolderPlus: 'icon', Play: 'icon', Pause: 'icon', ListPlus: 'icon', Shuffle: 'icon' },
      './LazyImage.jsx': 'image', './TrackRow.jsx': 'track', './catalog/SongColumnShelf.jsx': 'shelf',
      './catalog/AlbumPreviewGrid.jsx': 'albums', './catalog/CatalogSkeleton.jsx': 'skeleton',
      './catalog/CatalogReadState.jsx': 'read-state',
      './catalog/BatchSongBar.jsx': 'batch-bar', './ArtistMoreMenu.jsx': 'artist-photo-menu',
      './ArtistSourceFilterButton.jsx': 'source-filter',
      './catalog/InfiniteSongLoader.jsx': 'infinite-loader',
      './ArtistPhotoCredit.jsx': {
        default: 'photo-credit',
        hasArtistPhotoCredit: photo => Boolean((photo?.source === 'kugou' ? '酷狗音乐' : photo?.credit) || photo?.license || photo?.pageUrl),
      },
      './catalog/SectionHeading.jsx': 'heading', './PageBackButton.jsx': 'back',
      '../personalLibrary.js': {
        libraryEntityReference,
        usePersonalLibrary: () => ({ data: options.libraryItems ? { items: options.libraryItems } : null }),
      },
      '../utils.js': { hydrateSong: song => song, isPlayableSong: options.isPlayableSong || (() => true) },
      '../services/playerActions.js': { enqueueWithFeedback() {}, playShuffledWithFeedback() {} },
      '../store/useUIStore.js': { showToast() {}, useUIStore },
      '../store/usePlayerStore.js': { usePlayerStore: Object.assign(select => select({}),
        { getState: () => ({ appendSongs: songs => songs.length }) }) },
      '../services/catalogRead.js': {
        readArtist: (key, options) => new Promise(resolve => requests.push({ key, options, resolve })),
        resolveArtistByName: () => Promise.resolve(null),
      },
      '../hooks/useCatalogPage.js': { useCatalogPage: () => ({ items: [], status: 'idle', hasMore: false }),
        invalidateArtistCatalog: () => invalidations.push(1) },
      '../hooks/usePrivateMediaSource.js': { usePrivateMediaImage: src => ({ url: src, onError() {} }) },
      '../utils/navigation.js': { formatPath: route => JSON.stringify(route), returnToParentRoute: () => '',
        syncBrowserHistory: (url, options) => replacements.push({ route: JSON.parse(url), options: { ...options } }) },
    }, globals: { AbortController, URLSearchParams, CustomEvent,
      window: { addEventListener() {}, removeEventListener() {}, dispatchEvent: event => events.push(event), scrollY: 0 } },
  });
  return { ...fixture, requests, navigations, replacements, invalidations, events };
}

test('a group artist pages each source on the server and pins the filtered member', async () => {
  const fixture = groupFixture();
  fixture.render({ artist: { id: GROUP_ID, name: '周杰伦', view: 'songs' } });
  assert.equal(fixture.requests.length, 1);
  assert.equal(fixture.requests[0].key, GROUP_ID);
  assert.equal(fixture.requests[0].options.source, undefined);
  assert.equal(fixture.requests[0].options.visit, true);
  fixture.requests[0].resolve(groupProfile([localSong, kugouSong], { hasMore: true, nextCursor: 'all-2', total: 4 }));
  await flushBackgroundAsync();

  let tree = fixture.render();
  const filter = () => nodes(tree).find(node => node.type === 'source-filter');
  assert.deepEqual([...filter().props.sources], ['local', 'kugou']);
  const menu = () => nodes(tree).find(node => node.type === 'artist-photo-menu');
  assert.deepEqual({ ...menu().props.libraryRef }, { kind: 'artist', source: null, id: GROUP_ID });
  assert.equal(menu().props.group.id, GROUP_ID);
  assert.equal(typeof menu().props.onGroupSaved, 'function');
  assert.equal(typeof menu().props.onGroupDissolved, 'function');

  // Switching to a single source asks the server for that source and pins that member.
  filter().props.onChange('kugou');
  tree = fixture.render();
  assert.equal(fixture.requests.length, 2);
  assert.equal(fixture.requests[1].key, GROUP_ID);
  assert.equal(fixture.requests[1].options.source, 'kugou');
  assert.equal(fixture.requests[1].options.visit, false);
  fixture.requests[1].resolve(groupProfile([kugouSong], { hasMore: true, nextCursor: 'kg-2', total: 2 }));
  await flushBackgroundAsync();
  tree = fixture.render();
  assert.deepEqual(nodes(tree).filter(node => node.type === 'track').map(node => node.props.song.id), ['trk_kugou_1']);
  assert.deepEqual({ ...menu().props.libraryRef }, { kind: 'artist', source: 'kugou', id: kugouMember.id });

  // Paging keeps both the source filter and the cursor.
  const loader = nodes(tree).find(node => node.type === 'infinite-loader');
  assert.ok(loader, 'filtered group lists keep paging');
  assert.equal(loader.props.hasMore, true);
  const paging = loader.props.onLoadMore();
  await flushBackgroundAsync();
  assert.equal(fixture.requests.length, 3);
  assert.equal(fixture.requests[2].key, GROUP_ID);
  assert.equal(fixture.requests[2].options.source, 'kugou');
  assert.equal(fixture.requests[2].options.cursor, 'kg-2');
  fixture.requests[2].resolve({ id: GROUP_ID, songs: [kugouSong2], albums: [], hasMore: false, nextCursor: null, total: 2 });
  await paging;
  await flushBackgroundAsync();
  tree = fixture.render();
  assert.deepEqual(nodes(tree).filter(node => node.type === 'track').map(node => node.props.song.id),
    ['trk_kugou_1', 'trk_kugou_2']);
  fixture.unmount();
});

test('group save refreshes the catalog and dissolving redirects to the first remaining member', async () => {
  const fixture = groupFixture();
  fixture.render({ artist: { id: GROUP_ID, name: '周杰伦', view: 'songs' } });
  fixture.requests[0].resolve(groupProfile([localSong, kugouSong], { hasMore: false, total: 2 }));
  await flushBackgroundAsync();
  let tree = fixture.render();
  const menu = () => nodes(tree).find(node => node.type === 'artist-photo-menu');

  menu().props.onGroupSaved({ ...groupRecord, name: '周杰伦（合并）' });
  await flushBackgroundAsync();
  tree = fixture.render();
  assert.equal(fixture.invalidations.length, 1);
  assert.equal(fixture.events.at(-1).detail.identityChanged, true);
  assert.equal(fixture.requests.length, 2);
  fixture.requests[1].resolve(groupProfile([localSong, kugouSong], { hasMore: false, total: 2 }));
  await flushBackgroundAsync();

  tree = fixture.render();
  menu().props.onGroupDissolved([kugouMember, localMember]);
  assert.deepEqual(fixture.navigations, [{ id: kugouMember.id, name: '周杰伦', source: 'kugou', view: 'overview' }]);
  assert.deepEqual(fixture.replacements, [{
    route: { type: 'artist', id: kugouMember.id, name: '周杰伦', source: 'kugou', view: 'overview' },
    options: { replace: true },
  }]);
  fixture.unmount();
});

test('a dissolved member page redirects to the group while keeping the source filter', async () => {
  const fixture = groupFixture();
  fixture.render({ artist: { id: kugouMember.id, name: '周杰伦', source: 'kugou', view: 'songs', sourceFilter: 'kugou' } });
  assert.equal(fixture.requests.length, 1);
  assert.equal(fixture.requests[0].key, kugouMember.id);
  assert.equal(fixture.requests[0].options.source, undefined);
  fixture.requests[0].resolve({
    ...groupProfile([kugouSong], { hasMore: false, total: 1 }),
    id: kugouMember.id, source: 'kugou', sourceId: '9',
  });
  await flushBackgroundAsync();
  assert.deepEqual(fixture.navigations, [{
    id: GROUP_ID, name: '周杰伦', source: null, view: 'songs', sourceFilter: 'kugou',
  }]);
  assert.deepEqual(fixture.replacements, [{
    route: { type: 'artist', id: GROUP_ID, name: '周杰伦', source: null, view: 'songs', sourceFilter: 'kugou' },
    options: { replace: true },
  }]);
  fixture.unmount();
});

test('switching source filter pushes the URL filter param and syncs back to all without history replace', async () => {
  const fixture = groupFixture();
  let tree = fixture.render({ artist: { id: GROUP_ID, name: '周杰伦', view: 'overview' } });
  fixture.requests[0].resolve(groupProfile([localSong, kugouSong], { hasMore: false, total: 2 }));
  await flushBackgroundAsync();
  tree = fixture.render();

  const filterBtn = nodes(tree).find(node => node.type === 'source-filter');
  assert.ok(filterBtn);
  filterBtn.props.onChange('kugou');
  tree = fixture.render();
  assert.equal(nodes(tree).find(node => node.type === 'source-filter').props.value, 'kugou');
  assert.equal(fixture.replacements.at(-1).route.sourceFilter, 'kugou');
  assert.equal(fixture.replacements.at(-1).options?.replace, undefined);
  assert.equal(fixture.navigations.at(-1).sourceFilter, 'kugou');

  const latestFilterBtn = nodes(tree).find(node => node.type === 'source-filter');
  latestFilterBtn.props.onChange('all');
  tree = fixture.render();
  assert.equal(nodes(tree).find(node => node.type === 'source-filter').props.value, 'all');
  assert.equal(fixture.replacements.at(-1).route.sourceFilter, undefined);
  assert.equal(fixture.replacements.at(-1).options?.replace, undefined);
  assert.equal(fixture.navigations.at(-1).sourceFilter, undefined);
  fixture.unmount();
});

test('cold entry with URL sourceFilter fetches that group source immediately without an all-sources preflight', async () => {
  const fixture = groupFixture();
  fixture.render({ artist: { id: GROUP_ID, name: '周杰伦', view: 'overview', sourceFilter: 'kugou' } });
  assert.equal(fixture.requests.length, 1);
  assert.equal(fixture.requests[0].options.source, 'kugou');
  fixture.requests[0].resolve(groupProfile([kugouSong], { hasMore: false, total: 1 }));
  await flushBackgroundAsync();
  assert.equal(fixture.requests.length, 1, 'loaded group sources must not trigger a second redundant fetch');
  fixture.unmount();
});

test('all-unplayable artist songs hide play/shuffle menu entries and disable shuffle', async () => {
  const checkMenus = (all) => {
    const menus = all.filter(node => node.type === 'artist-photo-menu');
    assert.ok(menus.length > 0);
    for (const menu of menus) {
      const keys = (menu.props.extraItems || []).filter(Boolean).map(item => item.key);
      assert.equal(keys.includes('play'), false, 'play-all entry is hidden when nothing is playable');
      assert.equal(keys.includes('shuffle'), false, 'shuffle entry is hidden when nothing is playable');
      assert.equal(keys.includes('enqueue'), true, 'queue management entry remains');
    }
  };

  const overview = groupFixture({ isPlayableSong: () => false });
  overview.render({ artist: { id: GROUP_ID, name: '周杰伦', view: 'overview' } });
  overview.requests[0].resolve(groupProfile([localSong, kugouSong], { hasMore: false, total: 2 }));
  await flushBackgroundAsync();
  const overviewNodes = nodes(overview.render());
  checkMenus(overviewNodes);
  const buttons = overviewNodes.filter(node => node.type === 'button');
  const shuffle = buttons.find(node => node.props.title === '随机播放');
  assert.ok(shuffle, 'hero shuffle button is rendered');
  assert.equal(shuffle.props.disabled, true);
  const playAll = buttons.find(node => node.props.title === '播放全部');
  assert.ok(playAll, 'hero play-all button is rendered');
  assert.equal(playAll.props.disabled, true);
  overview.unmount();

  const songs = groupFixture({ isPlayableSong: () => false });
  songs.render({ artist: { id: GROUP_ID, name: '周杰伦', view: 'songs' } });
  songs.requests[0].resolve(groupProfile([localSong, kugouSong], { hasMore: false, total: 2 }));
  await flushBackgroundAsync();
  checkMenus(nodes(songs.render()));
  songs.unmount();
});

test('unmerged YouTube skips visit=1, 1-source group clears invalid filter, loadMore merges albums, and same-source pin prefers pinned member', async () => {
  const yt = groupFixture();
  yt.render({ artist: { id: 'art_youtube_UC1', name: 'YT Artist', source: 'youtube', view: 'overview' } });
  assert.equal(yt.requests[0].options.visit, false, 'unmerged YouTube never sends visit=1');
  yt.unmount();

  const singleSourceGroup = groupFixture();
  singleSourceGroup.render({ artist: { id: GROUP_ID, name: '周杰伦', view: 'overview', sourceFilter: 'kugou' } });
  singleSourceGroup.requests[0].resolve({
    ...groupProfile([localSong], { hasMore: false, total: 1 }),
    sources: ['local'],
    members: [localMember],
  });
  await flushBackgroundAsync();
  const singleTree = singleSourceGroup.render();
  assert.equal(nodes(singleTree).find(node => node.type === 'source-filter').props.value, 'all');
  singleSourceGroup.unmount();

  const memberA = { id: 'art_kugou_a', source: 'kugou', name: 'A', position: 0 };
  const memberB = { id: 'art_kugou_b', source: 'kugou', name: 'B', position: 1 };
  const multi = groupFixture({ libraryItems: [{ kind: 'artist', source: 'kugou', id: memberB.id }] });
  multi.render({ artist: { id: GROUP_ID, name: 'AB', view: 'songs', sourceFilter: 'kugou' } });
  multi.requests[0].resolve({
    ...groupProfile([kugouSong], { hasMore: true, nextCursor: 'p2', total: 5, albums: [{ id: 'alb_1', source: 'kugou', title: 'Album 1' }] }),
    sources: ['kugou'],
    members: [memberA, memberB],
  });
  await flushBackgroundAsync();
  let multiTree = multi.render();
  assert.deepEqual({ ...nodes(multiTree).find(node => node.type === 'artist-photo-menu').props.libraryRef },
    { kind: 'artist', source: 'kugou', id: memberB.id }, 'prefers the already-pinned same-source member');

  const loader = nodes(multiTree).find(node => node.type === 'infinite-loader');
  const paging = loader.props.onLoadMore();
  await flushBackgroundAsync();
  multi.requests[1].resolve({
    id: GROUP_ID, songs: [kugouSong2], albums: [{ id: 'alb_2', source: 'kugou', title: 'Album 2' }],
    hasMore: false, nextCursor: null, total: 2,
  });
  await paging;
  await flushBackgroundAsync();
  multiTree = multi.render();
  const albums = nodes(multiTree).find(node => node.type === 'artist-photo-menu');
  assert.ok(albums);
  multi.unmount();

  const noCredit = groupFixture();
  noCredit.render({ artist: { id: GROUP_ID, name: '周杰伦', view: 'overview' } });
  noCredit.requests[0].resolve(groupProfile([localSong], { hasMore: false, total: 1, photo: { source: 'upload', url: '/media/artist-photos/g?v=1' } }));
  await flushBackgroundAsync();
  const noCreditTree = noCredit.render();
  assert.equal(nodes(noCreditTree).some(node => node.type === 'photo-credit'), false, 'upload photo without credit renders no empty capsule');
  noCredit.unmount();
});
