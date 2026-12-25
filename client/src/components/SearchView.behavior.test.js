import assert from 'node:assert/strict';
import test from 'node:test';
import { createBackgroundModuleHarness } from '../test/fullscreenBackgroundHarness.js';
import { isPlayableSong, trackToSong } from '../utils.js';
import { createSearchPageCache, searchPageKey } from '../utils/searchPageCache.js';

const nodes = tree => (tree && typeof tree === 'object'
  ? [tree, ...(tree.props?.children || []).flat(Infinity).flatMap(nodes)] : []);
const translate = (value, args = {}) => value.replace(/\{(\w+)\}/gu, (_, key) => args[key] ?? '');
const asStore = (state) => Object.assign(selector => selector(state), { getState: () => state });

const localSong = (id) => ({
  id, source: 'local', title: `亮歌 ${id}`, artist: '歌手', album: '专辑',
  audio_url: `/media/${id}`, availability: { status: 'available', reason: null },
});
const greySong = (id) => ({
  id, source: 'youtube', title: `灰歌 ${id}`, artist: '歌手', album: '专辑',
  audio_url: `/media/${id}`, availability: { status: 'source_disabled', reason: 'SOURCE_DISABLED' },
});

function searchViewFixture({ songs, view = 'overview' }) {
  const calls = { play: [], playFromDiscovery: [], plans: [], toasts: [], queueEdits: [] };
  let playResult = true;
  let planResult = { action: 'noop', playlist: [], affectedSongIds: [] };
  const route = { query: 'test', view };
  const cache = createSearchPageCache();
  cache.set(searchPageKey('test', 'all', 'all'), {
    songs, hasMore: false, nextCursor: null, sourceWarnings: [],
  });
  const uiState = {
    authSession: { authenticated: true, user: { accountId: 'member-a' } },
    openAddToPlaylist: selected => calls.queueEdits.push(['playlist', selected]),
    openArtistDrawer: () => {},
  };
  const playerState = {
    playSong: (first, list) => { calls.play.push([first, list]); return playResult; },
    currentSong: null,
    isPlaying: false,
    playlist: [],
    setPlaylist: (playlist, options) => calls.queueEdits.push(['set', playlist, options]),
  };
  const catalogResource = () => ({
    items: [], status: 'ready', hasMore: false, total: 0, requestError: null,
    sourceWarnings: [], loadMore() {}, loadingMore: false, refreshing: false,
  });
  const harness = createBackgroundModuleHarness({
    file: new URL('./SearchView.jsx', import.meta.url),
    exportName: 'default',
    modules: {
      '../services/musicSources.js': { subscribeMusicSources: () => () => {} },
      '../services/catalogRead.js': { resolveArtistRouteTarget: async artist => artist },
      '../utils/musicSource.js': {
        artistIdentity: artist => artist?.name || '',
        canUseLocalSongLibrary: () => true,
        canReferenceAccountSong: () => true,
        canRestartExternalSongSearch: () => false,
        continuedSongSearchWarnings: () => [],
        formatSearchSourceWarning: () => '',
      },
      '../i18n/index.js': { t: translate, useLocale: () => 'zh' },
      'lucide-react': new Proxy({}, { get: (_target, key) => String(key) }),
      '../store/useUIStore': { useUIStore: asStore(uiState), showToast: message => calls.toasts.push(message) },
      '../store/usePlayerStore': { usePlayerStore: asStore(playerState) },
      '../store/playerQueue.js': { planQueueEdit: (...args) => { calls.plans.push(args); return planResult; } },
      '../accountPlaylists.js': { useAccountPlaylists: selector => selector({ playlists: [] }) },
      'zustand/react/shallow': { useShallow: selector => selector },
      '../utils.js': { isPlayableSong, resolveCoverUrl: value => value || '', trackToSong },
      '../utils/catalogIdentity.js': { shortSourceLabel: () => '' },
      '../services/sourceAvailability.js': { useSourceAvailabilityRevision: () => 0 },
      '../utils/searchHistory.js': {
        loadRecentSearches: () => [], saveRecentSearchToStorage: () => [], removeRecentSearchFromStorage: () => [],
        clearRecentSearchesFromStorage: () => [], loadRecentSearchEntities: () => [],
        saveRecentSearchEntity: () => [], removeRecentSearchEntity: () => [], clearRecentSearchEntities: () => [],
      },
      '../utils/songType.js': { resolveSongLanguage: () => 'other' },
      '../constants/language.js': { getLanguageShortLabel: () => '中' },
      '../services/apiBase.js': { getApiBaseUrl: () => '' },
      '../services/authenticatedFetch.js': {
        authenticatedFetch: async () => ({ ok: true, status: 200, json: async () => ({ ok: true, data: { tracks: [] } }) }),
      },
      '../hooks/useCatalogPage.js': {
        useCatalogPage: () => catalogResource(), invalidateCatalogSearch: () => {},
      },
      '../utils/navigation.js': { formatPath: () => '/search', returnToParentRoute: () => {}, syncBrowserHistory: () => {} },
      './PageBackButton.jsx': 'back',
      './LazyImage.jsx': 'image',
      './catalog/ArtistCard.jsx': 'artist-card',
      './catalog/ArtistPreviewRow.jsx': 'artist-row',
      './catalog/SectionHeading.jsx': 'heading',
      './catalog/SongColumnShelf.jsx': 'shelf',
      './catalog/AlbumPreviewGrid.jsx': 'albums',
      './catalog/CollectionCard.jsx': 'collection',
      './PlaylistCover.jsx': 'playlist-cover',
      './catalog/BatchSongBar.jsx': 'batch',
      './catalog/ActionCircleButton.jsx': 'action-btn',
      './catalog/InfiniteSongLoader.jsx': 'infinite-loader',
      './catalog/CatalogReadState.jsx': 'read-state',
      './catalog/CatalogSkeleton.jsx': 'skeleton',
      './catalog/previewVisibility.js': { hasPreviewOverflow: () => false },
      '../hooks/useFavoriteSongAction.js': {
        useFavoriteSongAction: () => ({
          favoriteSongIds: new Set(), pendingSongIds: new Set(), justAddedSongIds: new Set(),
          toggleFavorite() {}, clearAddedAnimation() {},
        }),
      },
      '../services/playerActions.js': {
        insertNextWithFeedback: (...args) => calls.queueEdits.push(['insert-next', args]),
        playFromDiscovery: (...args) => { calls.playFromDiscovery.push(args); return true; },
      },
      '../services/songApi.js': { fetchSongById: async () => null },
      './search/HighlightText.jsx': { HighlightText: 'highlight' },
      './TrackRow.jsx': { TrackRow: 'track' },
      './search/SearchSongsHeader.jsx': 'songs-header',
      './search/SearchRecentSection.jsx': 'recent-section',
      './search/RecentSearchCard.jsx': 'recent-card',
      './search/SearchSourceFilterBar.jsx': {
        useEnabledSearchSources: () => ({ sources: [], loaded: true }),
        buildSourceWarningMap: () => ({}),
      },
      './ArtistSourceFilterButton.jsx': { SourceFilterMenuButton: 'source-filter' },
      './search/searchBulkSelection.js': {
        MAX_SEARCH_BULK_SELECTION: 100,
        resolveSelectedSearchSongs: () => [],
        toggleSearchBulkSelection: () => ({ selectedIds: [] }),
      },
      '../utils/searchPageCache.js': { createSearchPageCache, searchPageKey },
    },
    globals: {
      window: { addEventListener() {}, removeEventListener() {} },
      document: { querySelector: () => null },
      setTimeout, clearTimeout, AbortController,
    },
  });
  const render = () => harness.render({ route, songsMap: {}, cache });
  return {
    calls, render, unmount: harness.unmount,
    setPlayResult(value) { playResult = value; },
    setPlanResult(value) { planResult = value; },
    actionButton: label => nodes(render()).find(node => node.type === 'action-btn' && node.props.label === label),
  };
}

test('handlePlayAll starts from the first playable search result and reports the playable count', () => {
  const bright1 = localSong('bright1'), bright2 = localSong('bright2');
  const fixture = searchViewFixture({ songs: [greySong('grey1'), bright1, greySong('grey2'), bright2] });
  const playAll = fixture.actionButton('播放全部');
  assert.equal(playAll.props.disabled, false);
  playAll.props.onClick();

  assert.equal(fixture.calls.play.length, 1);
  assert.equal(fixture.calls.play[0][0].id, 'bright1', 'starts from the first playable song, not the grey head');
  assert.deepEqual(fixture.calls.play[0][1].map(song => song.id), ['grey1', 'bright1', 'grey2', 'bright2']);
  assert.deepEqual(fixture.calls.toasts, ['已开始播放全部 2 首歌曲']);
  fixture.unmount();
});

test('handlePlayAll does not show a success toast when playback is refused', () => {
  const fixture = searchViewFixture({ songs: [greySong('grey1'), localSong('bright1')] });
  fixture.setPlayResult(false);
  fixture.actionButton('播放全部').props.onClick();
  assert.equal(fixture.calls.play.length, 1);
  assert.deepEqual(fixture.calls.toasts, []);
  fixture.unmount();
});

test('all-grey search results keep rows and selection but disable playback actions', () => {
  const fixture = searchViewFixture({ songs: [greySong('grey1'), greySong('grey2')] });
  let tree = fixture.render();
  assert.equal(nodes(tree).filter(node => node.type === 'track').length, 2, 'grey songs stay visible instead of being filtered out');
  assert.equal(fixture.actionButton('播放全部').props.disabled, true);
  assert.equal(fixture.actionButton('多选').props.disabled, false, 'multi-select remains available for management');

  fixture.actionButton('播放全部').props.onClick();
  assert.equal(fixture.calls.play.length, 0);
  assert.deepEqual(fixture.calls.toasts, ['暂无可播放歌曲']);
  fixture.unmount();

  const songsView = searchViewFixture({ songs: [greySong('grey1')], view: 'songs' });
  tree = songsView.render();
  const header = nodes(tree).find(node => node.type === 'songs-header');
  assert.equal(header.props.playbackDisabled, true);
  assert.equal(header.props.disabled, false, 'multi-select stays enabled in the full songs view');
  header.props.onPlayAll();
  header.props.onInsertAllNext();
  assert.equal(songsView.calls.play.length, 0);
  assert.equal(songsView.calls.plans.length, 0);
  assert.deepEqual(songsView.calls.toasts, ['暂无可播放歌曲']);
  songsView.unmount();
});
