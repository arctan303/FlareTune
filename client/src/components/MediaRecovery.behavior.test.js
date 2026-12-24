import test from 'node:test';
import assert from 'node:assert/strict';
import { createBackgroundModuleHarness, createBackgroundScheduler, flushBackgroundAsync } from '../test/fullscreenBackgroundHarness.js';
import { libraryEntityReference, libraryShelfEntries } from '../personalLibrary.js';

const flatten = tree => tree && typeof tree === 'object' ? [tree, ...(tree.props?.children || []).flat(Infinity).flatMap(flatten)] : [];
const playerStore = Object.assign(select => select({}), { getState: () => ({ togglePlay() {}, playSong() {} }) });

test('album background failure retains readable tracks and offers local retry without leaking them into a different album', async () => {
  const requests = [];
  const album = { title: 'Saved album', songs: [{ id: 'track' }] };
  const harness = createBackgroundModuleHarness({ file: new URL('./AlbumDetailView.jsx', import.meta.url),
    modules: {
      '../hooks/useMusicSourcesRevision.js': { useMusicSourcesRevision: () => 0 },
      '../services/musicSources.js': { getMusicSourcesRevision: () => 0 },
      '../utils/musicSource.js': { artistFromSong: () => null, isYouTubeEntity: () => false, isExternalEntity: () => false },
      '../i18n/index.js': { t: value => value }, 'lucide-react': { CheckSquare: 'icon', FolderPlus: 'icon', ListPlus: 'icon', Pause: 'icon', Play: 'play', Shuffle: 'icon', UserRound: 'icon' },
      '../services/catalogRead.js': { peekCachedAlbum: id => id === 'one' ? album : null,
        readAlbum: id => new Promise((resolve, reject) => requests.push({ id, resolve, reject })) },
      '../services/playerActions.js': { enqueueWithFeedback() {}, playShuffledWithFeedback() {} },
      '../store/usePlayerStore.js': { usePlayerStore: playerStore },
      '../store/usePlayHistoryStore.js': { usePlayHistoryStore: { getState: () => ({ recordCollectionPlay() {} }) } },
      '../store/useUIStore.js': { useUIStore: Object.assign(select => select({ authSession: null }), { getState: () => ({ openArtistDrawer() {} }) }) },
      '../personalLibrary.js': { libraryEntityReference }, './ArtistPhotoMenu.jsx': 'detail-menu',
      './catalog/BatchSongBar.jsx': 'batch-bar',
      './catalog/CollectionDetailSkeleton.jsx': 'skeleton', './SettingsControls.jsx': { SettingsButton: 'button' },
      './LazyImage.jsx': 'image', './TrackRow.jsx': 'track', './catalog/CollectionDetailPage.jsx': 'collection', './PageBackButton.jsx': 'back',
      '../utils.js': { hydrateSong: value => value, isPlayableSong: () => true, resolveCoverUrl: value => value },
    }, globals: { AbortController } });
  const props = { id: 'one', isSongLiked: () => false };
  let tree = harness.render(props); assert.equal(tree.type, 'collection'); assert.equal(flatten(tree).some(node => node.type === 'track'), true);
  requests[0].reject(new Error('offline')); await flushBackgroundAsync(); tree = harness.render();
  assert.equal(tree.type, 'collection'); assert.equal(tree.props.title, 'Saved album');
  assert.equal(flatten(tree).some(node => node.props?.role === 'alert'), true);
  flatten(tree).find(node => node.type === 'button' && node.props.children.includes('重试')).props.onClick();
  harness.render(); assert.equal(requests.length, 2);
  requests[1].resolve(album); await flushBackgroundAsync(); tree = harness.render();
  assert.equal(flatten(tree).some(node => node.props?.role === 'alert'), false);
  tree = harness.render({ ...props, id: 'two' }); assert.equal(tree.type, 'skeleton');
  harness.unmount();
});

test('unavailable external albums keep the stable reference needed to remove their saved entry', async () => {
  const harness = createBackgroundModuleHarness({ file: new URL('./AlbumDetailView.jsx', import.meta.url),
    modules: {
      '../hooks/useMusicSourcesRevision.js': { useMusicSourcesRevision: () => 0 },
      '../services/musicSources.js': { getMusicSourcesRevision: () => 0 },
      '../i18n/index.js': { t: value => value }, 'lucide-react': {},
      '../services/catalogRead.js': { peekCachedAlbum: () => null, async readAlbum() { throw new Error('unavailable'); } },
      '../services/playerActions.js': { enqueueWithFeedback() {}, playShuffledWithFeedback() {} },
      '../store/usePlayerStore.js': { usePlayerStore: playerStore },
      '../store/usePlayHistoryStore.js': { usePlayHistoryStore: { getState: () => ({ recordCollectionPlay() {} }) } },
      './catalog/BatchSongBar.jsx': 'batch-bar',
      './catalog/CollectionDetailSkeleton.jsx': 'skeleton', './SettingsControls.jsx': { SettingsButton: 'button' },
      './LazyImage.jsx': 'image', './TrackRow.jsx': 'track', './catalog/CollectionDetailPage.jsx': 'collection', './PageBackButton.jsx': 'back',
      '../store/useUIStore.js': { useUIStore: select => select({ authSession: { authenticated: true, user: { accountId: 'member' } } }) },
      '../personalLibrary.js': { libraryEntityReference }, './ArtistPhotoMenu.jsx': 'detail-menu',
      '../utils.js': { hydrateSong: value => value, isPlayableSong: () => true, resolveCoverUrl: value => value },
    }, globals: { AbortController } });
  harness.render({ id: 'alb_youtube_MPREb_sample' });
  await flushBackgroundAsync();
  const menu = flatten(harness.render()).find(node => node.type === 'detail-menu');
  assert.equal(menu.props.libraryRef.id, 'alb_youtube_MPREb_sample');
  assert.equal(menu.props.libraryRef.source, 'youtube');
  assert.equal(menu.props.libraryRef.kind, 'album');
  harness.unmount();
});

test('listening stats fetch on entry, offer a retry after failure, and reset on account switch', async () => {
  const requests = [];
  const state = { ownerSubject: 'first', identityReady: true, topSongs: [{ id: 'cached', title: 'Cached partial' }],
    setDetailViewActive() {}, refreshRemoteStats: () => new Promise(resolve => requests.push(resolve)) };
  const usePlayStatsStore = selector => selector(state); usePlayStatsStore.getState = () => state;
  const harness = createBackgroundModuleHarness({ file: new URL('./PlayStatsDetailView.jsx', import.meta.url),
    modules: { 'lucide-react': { RefreshCw: 'refresh' }, '../i18n/index.js': { t: value => value },
      '../utils': { hydrateSong: value => value }, '../store/usePlayStatsStore.js': { usePlayStatsStore },
      './PageBackButton.jsx': 'back', './TrackRow.jsx': 'track', './catalog/CatalogSkeleton.jsx': 'skeleton' }, globals: {} });
  let tree = harness.render({ songsMap: {} }); assert.equal(flatten(tree).some(node => node.type === 'skeleton'), true);
  assert.equal(flatten(tree).some(node => node.type === 'track'), false, 'persisted partial stats are not treated as an authoritative first view');
  requests[0]({ ok: false }); await flushBackgroundAsync(); tree = harness.render();
  assert.equal(flatten(tree).some(node => node.props?.role === 'alert'), true);
  flatten(tree).find(node => node.type === 'button').props.onClick();
  state.topSongs = [{ id: 'one', title: 'Remote' }]; requests[1]({ ok: true }); await flushBackgroundAsync();
  tree = harness.render(); assert.equal(flatten(tree).filter(node => node.type === 'track').length, 1);
  assert.equal(flatten(tree).some(node => node.type === 'button'), false, 'the retry disappears after a successful read');
  state.ownerSubject = 'second'; tree = harness.render(); assert.equal(flatten(tree).some(node => node.type === 'track'), false, 'account switches do not inherit the old verified list');
  harness.unmount();
});

test('queue exposes keyboard-activatable songs and bounded arrow-key reordering through existing store actions', () => {
  const scheduler = createBackgroundScheduler(); const played = [], moved = [];
  const player = { playlist: [{ id: 'one', title: 'One', artist: 'Artist', audio_url: '/one.mp3' }, { id: 'two', title: 'Two', artist: 'Artist', audio_url: '/two.mp3' }],
    currentSong: { id: 'one' }, isPlaying: false, playSong: song => played.push(song.id), reorderPlaylist: (...args) => moved.push(args) };
  const usePlayerStore = selector => selector(player);
  const harness = createBackgroundModuleHarness({ file: new URL('./PlaylistDrawer.jsx', import.meta.url),
    modules: { '../i18n/index.js': { t: (value, vars = {}) => value.replace(/\{(\w+)\}/g, (_all, key) => vars[key] ?? key) },
      'lucide-react': {}, '../store/usePlayerStore': { usePlayerStore },
      '../store/useUIStore': { showToast() {}, useUIStore: selector => selector({ isPlaylistOpen: true, setIsPlaylistOpen() {}, openAddToPlaylist() {}, authSession: { authenticated: true } }) },
      '../accountPlaylists.js': { accountPlaylistsStore: { getState: () => ({ createPlaylist: async () => ({ outcome: 'applied', playlist: { id: 'pl_q', name: 'Queue' } }) }) } },
      '../utils/saveQueueAsPlaylist.js': {
        MAX_QUEUE_PLAYLIST_NAME_LENGTH: 40,
        MAX_QUEUE_PLAYLIST_TRACKS: 500,
        extractSaveableQueueTrackIds: (list) => ({ trackIds: list.map((item) => item.id), truncatedCount: 0, skippedCount: 0 }),
        formatDefaultQueueTimestamp: () => '2026-12-09 12:00',
        saveQueueAsPlaylist: async () => ({ name: 'Queue', savedCount: 2 }),
        validateQueuePlaylistName: (value) => String(value ?? '').trim() || null,
      },
      '../hooks/useFavoriteSongAction.js': { useFavoriteSongAction: () => ({ favoriteSongIds: new Set(), toggleFavorite() {} }) },
      '../services/playerActions.js': { insertNextWithFeedback() {} },
      './catalog/SongActionsMenu.jsx': 'song-menu',
      './QualityBadge': 'quality', './LazyImage': 'image', 'zustand/react/shallow': { useShallow: selector => selector },
      '../hooks/useVerticalReorderDrag.js': () => ({ clearDrag() {}, getRowStyle: () => ({}) }),
      './drawers/DrawerFrame': 'drawer', './drawers/useDrawerTransition': { useDrawerTransition: () => ({ mounted: true, visible: true }) },
      '../plugins/contributions.js': { usePluginContribution: () => ({ available: false }) },
    }, globals: { ...scheduler, document: { activeElement: null }, window: { addEventListener() {}, removeEventListener() {} }, HTMLElement: class {} } });
  const tree = harness.render(); const buttons = flatten(tree).filter(node => node.type === 'button');
  const song = buttons.find(node => node.props['aria-label'] === '播放 Two - Artist');
  assert.ok(song, 'playing a queue item is exposed as a native button'); song.props.onClick(); assert.deepEqual(played, ['two']);
  const handle = buttons.find(node => node.props['aria-label'] === '调整 One 排序，使用上下方向键移动');
  const more = buttons.find(node => node.props['aria-label'] === '歌曲选项：One');
  const remove = buttons.find(node => node.props['aria-label'] === '从播放列表移出 One');
  assert.deepEqual(buttons.slice(buttons.indexOf(handle) - 2, buttons.indexOf(handle) + 1), [remove, more, handle]);
  let prevented = 0; const press = key => handle.props.onKeyDown({ key, preventDefault: () => prevented++, stopPropagation() {} });
  press('ArrowUp'); assert.equal(moved.length, 0); press('ArrowDown'); assert.deepEqual(moved, [[0, 1]]); assert.equal(prevented, 2);
  harness.unmount();
});

test('empty personal playlist routes to search when the optional assistant is unavailable', () => {
  let searches = 0, assistants = 0;
  const harness = createBackgroundModuleHarness({ file: new URL('./PlaylistDetailView.jsx', import.meta.url),
    modules: { '../i18n/index.js': { t: value => value }, 'lucide-react': {},
      '../hooks/usePlaylistEditor.js': () => ({ isEditing: false }), './LazyImage': 'image', './PlaylistEditableTracks.jsx': 'editor',
      './PageBackButton.jsx': 'back', './PlaylistCover': 'cover', './TrackRow': 'track', './UserImageEditor.jsx': 'image-editor',
      './catalog/BatchSongBar.jsx': 'batch-bar', './catalog/DetailMoreMenu.jsx': 'detail-menu',
      './ArtistSourceFilterButton.jsx': 'source-filter',
      './PlaylistDetailSupport.jsx': { cleanPlaylistDescription: value => value, PendingPlaylistDetail: 'pending', PlaylistDescriptionDrawer: 'description' },
      '../accountPlaylists.js': { accountPlaylistsStore: { getState: () => ({ details: {}, playlists: [], removeSongs: async () => {} }) } },
      '../services/playerActions.js': { enqueueWithFeedback() {}, playShuffledWithFeedback() {} },
      '../store/usePlayerStore.js': { usePlayerStore: playerStore },
      '../store/usePlayHistoryStore.js': { usePlayHistoryStore: { getState: () => ({ recordCollectionPlay() {} }) } },
      '../store/useUIStore.js': { showToast() {} },
      '../utils.js': { isPlayableSong: () => true },
      '../constants/roamLanguages.js': { localizeLibraryPlaylist: (playlist, info) => ({ playlist, info }) } }, globals: {} });
  const props = { isViewingPlaylist: true, playlist: { id: 'empty', kind: 'regular', name: 'Empty' }, playlistInfo: {},
    playlistSongs: [], isPersonalPlaylist: true, onOpenSearch: () => searches++, onOpenAssistant: () => assistants++ };
  let tree = harness.render(props);
  flatten(tree).find(node => node.type === 'button' && node.props.className.includes('local-playlist-empty__action')).props.onClick();
  assert.equal(searches, 1); assert.equal(assistants, 0);
  tree = harness.render({ ...props, assistantAvailable: true });
  flatten(tree).find(node => node.type === 'button' && node.props.className.includes('local-playlist-empty__action')).props.onClick();
  assert.equal(assistants, 1); harness.unmount();
});

test('library cold load has structure, and create failures preserve correctly labelled inputs and associated error text', async () => {
  const harness = createBackgroundModuleHarness({ file: new URL('./AllPlaylistsView.jsx', import.meta.url),
    modules: { '../i18n/index.js': { t: value => value }, 'react-dom': { createPortal: tree => tree, flushSync: fn => fn() }, 'lucide-react': {},
      './PlaylistShelfGrid.jsx': 'shelf', './catalog/CollectionCard.jsx': { CollectionCardCover: 'cover' }, './PageBackButton.jsx': 'back',
      '../personalLibrary.js': { usePersonalLibrary: () => ({}), libraryShelfEntries },
      '../accountPlaylists.js': { useAccountPlaylists: selector => selector({ playlists: [], shelf: null }),
        accountPlaylistsStore: { getState: () => ({ createPlaylist: async () => { throw new Error('offline'); } }) } },
      '../store/useUIStore.js': { showToast() {}, useUIStore: selector => selector({ authSession: { user: { accountId: 'A' } } }) }, './catalog/CatalogSkeleton.jsx': 'skeleton',
      '../hooks/useModalFocus.js': { useModalFocus() {} } },
    globals: { crypto, document: { body: {} }, window: { addEventListener() {}, removeEventListener() {} }, clearTimeout } });
  const props = { playlists: [], isAuthenticated: true, accountStatus: 'loading' };
  let tree = harness.render(props); assert.equal(flatten(tree).some(node => node.type === 'skeleton'), true);
  tree = harness.render({ ...props, accountStatus: 'ready' });
  flatten(tree).find(node => node.type === 'shelf').props.appendChild.props.onClick(); tree = harness.render();
  const name = flatten(tree).find(node => node.props?.id === 'create-playlist-name');
  assert.ok(flatten(tree).some(node => node.type === 'label' && node.props.htmlFor === name.props.id));
  name.props.onChange({ target: { value: 'My draft' } }); tree = harness.render();
  await flatten(tree).find(node => node.type === 'form').props.onSubmit({ preventDefault() {} }); tree = harness.render();
  const field = flatten(tree).find(node => node.props?.id === 'create-playlist-name');
  assert.equal(field.props.value, 'My draft'); assert.equal(field.props['aria-invalid'], undefined, 'network failure does not falsely mark a valid name invalid');
  const error = flatten(tree).find(node => node.props?.id === field.props['aria-describedby']);
  assert.equal(error.props.role, 'alert'); assert.equal(error.props.children[0], 'offline');
  harness.unmount();
});

test('library sorting and saved custom order retain pinned album and artist identities', async () => {
  const favorite = { id: 'favorite', kind: 'favorite', name: 'My favorites' };
  const playlist = { id: 'playlist', kind: 'regular', name: 'Middle playlist' };
  const session = { user: { accountId: 'member' } };
  const openedPlaylists = [];
  const openedPins = [];
  const saves = [];
  const library = {
    subject: 'member', status: 'ready',
    data: { revision: 6, items: [
      { kind: 'playlist', id: favorite.id, source: 'local', title: favorite.name, playlistKind: 'favorite' },
      { kind: 'album', id: 'album', source: 'youtube', title: 'Z Album' },
      { kind: 'playlist', id: playlist.id, source: 'local', title: playlist.name },
      { kind: 'artist', id: 'artist', source: 'local', title: 'A Artist' },
    ] },
    refresh: async () => {},
    save: async (order, currentSession) => saves.push([order, currentSession]),
  };
  const harness = createBackgroundModuleHarness({ file: new URL('./AllPlaylistsView.jsx', import.meta.url),
    modules: { '../i18n/index.js': { t: value => value }, 'react-dom': { createPortal: tree => tree, flushSync: fn => fn() }, 'lucide-react': {},
      './PlaylistShelfGrid.jsx': 'shelf', './catalog/CollectionCard.jsx': { CollectionCardCover: 'cover' }, './PageBackButton.jsx': 'back',
      '../personalLibrary.js': { usePersonalLibrary: () => library, libraryShelfEntries },
      '../accountPlaylists.js': { useAccountPlaylists: select => select({ playlists: [favorite, playlist], shelf: null }) },
      '../store/useUIStore.js': { showToast() {}, useUIStore: select => select({ authSession: session }) },
      './catalog/CatalogSkeleton.jsx': 'skeleton', '../hooks/useModalFocus.js': { useModalFocus() {} } },
    globals: { window: { addEventListener() {}, removeEventListener() {} }, clearTimeout } });
  const props = { playlists: [playlist], session, isAuthenticated: true, standalone: true,
    onOpen: item => openedPlaylists.push(item.id), onOpenPinned: item => openedPins.push(item.libraryRef) };
  let tree = harness.render(props);
  const find = predicate => flatten(tree).find(predicate);
  const shelf = () => find(node => node.type === 'shelf').props;
  assert.deepEqual(shelf().playlists.map(item => item.id), ['favorite', 'album', 'playlist', 'artist']);
  const [first, album, middle, artist] = shelf().playlists;
  shelf().onOpen(album);
  shelf().onOpen(middle);
  assert.deepEqual(openedPins, [{ kind: 'album', source: 'youtube', id: 'album' }]);
  assert.deepEqual(openedPlaylists, ['playlist']);
  find(node => node.props?.['aria-label'] === '调整资料库顺序').props.onClick();
  tree = harness.render();
  shelf().onMoveBy(3, -1);
  tree = harness.render();
  await find(node => node.type === 'button' && flatten(node).some(child => child.props?.children?.includes('完成保存'))).props.onClick();
  assert.equal(saves.length, 1);
  assert.equal(saves[0][1], session);
  assert.equal(saves[0][0].expectedRevision, 6);
  assert.deepEqual(Array.from(saves[0][0].items), [first.libraryRef, album.libraryRef, artist.libraryRef, middle.libraryRef]);
  harness.unmount();
});
