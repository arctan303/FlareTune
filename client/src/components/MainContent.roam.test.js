import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { transformSync } from 'esbuild';
import { formatPath, parsePathname } from '../utils/navigation.js';
import { createSearchPageCache } from '../utils/searchPageCache.js';
import { createLatestRequestGuard } from '../utils/expiringAsyncCache.js';

const catalogChanged = 'flaretune:catalog-revision-changed';

function mainContent(available, { initialPlaylist = null, loadPlaylistPayload = () => { throw Error('Unexpected playlist request'); } } = {}) {
  const seen = {}, returns = [], navigations = [];
  const events = new EventTarget();
  const effects = [];
  let cacheInvalidations = 0;
  const capture = name => props => { seen[name] = props; return React.createElement('div', { 'data-view': name }); };
  const ui = { authSession: { authenticated: true, user: { accountId: 'fixture', role: 'member' }, csrfToken: 'fixture-session' },
    viewingPlaylistData: initialPlaylist, playlistSongs: [], playlistInfo: null, isViewingPlaylist: Boolean(initialPlaylist),
    setViewingPlaylist(playlist, songs, info) { Object.assign(ui, { viewingPlaylistData: playlist, playlistSongs: songs, playlistInfo: info }); },
    closeViewingPlaylist() {}, isViewingAdmin: false, setIsViewingAdmin() {},
    isArtistDrawerOpen: false, setIsArtistDrawerOpen() {}, activeArtistData: null, setIsAccountPlaylistOpen() {}, openAddToPlaylist() {} };
  const useUIStore = Object.assign(select => select(ui), { getState: () => ui });
  const account = { playlists: [], details: {}, shelf: [], status: 'ready', error: null };
  const dependencies = {
    react: { ...React, lazy: () => capture('lazy-plugin-or-admin'), useEffect: effect => effects.push(effect) },
    '../i18n/index.js': { t: key => key }, '../store/useUIStore': { useUIStore, showToast() {} },
    '../store/usePlayerStore': { usePlayerStore: select => select({ currentSong: null, isPlaying: false, playlist: [], playSong() {} }) },
    '../utils': { hydrateSong: song => song }, 'zustand/react/shallow': { useShallow: value => value },
    '../utils/expiringAsyncCache': { createLatestRequestGuard },
    '../accountPlaylists.js': { useAccountPlaylists: select => select(account), accountPlaylistsStore: { getState: () => ({}) }, isAccountPlaylistStaleError: () => false },
    '../accountPlaylistOrdering.js': { resolveVisibleShelfPlaylists: () => [] },
    '../services/playlistPayloadLoader.js': { createMemberPlaylistInfo() {}, loadPlaylistPayload, invalidateLibraryPayloadCache() { cacheInvalidations++; } },
    '../services/accountBrowseSync.js': { CATALOG_REVISION_EVENT: catalogChanged },
    '../hooks/useRandomSongs': { useRandomSongs: () => ({ songs: [], isLoading: false, refresh() {} }) },
    '../utils/searchPageCache.js': { createSearchPageCache },
    './PlaylistCover.jsx': { getPlaylistCoverUrls: () => [], PLAYLIST_COVER_FALLBACK: 'placeholder' },
    '../utils/navigation.js': { formatPath, returnToOriginRoute: fallback => returns.push(fallback), syncBrowserHistory: url => navigations.push(url) },
    '../utils/pinnedNavigation.js': { openPinnedEntry() {} },
    '../hooks/useFavoriteSongAction.js': { useFavoriteSongAction: () => ({ favoritePlaylist: null, favoriteDetail: null, favoriteSongIds: new Set(), toggleFavorite() {} }) },
    '../services/playerActions.js': { insertNextWithFeedback() {} },
    '../store/usePlayStatsStore.js': { usePlayStatsStore: select => select({ listeningPreview: [] }) },
    '../utils/topArtists.js': { deriveTopArtists: () => [] },
    '../services/dailyRecommendations.js': { createDailyRecommendationPlaylist: () => ({}) },
    '../plugins/contributions.js': { usePluginContribution: (_id, _slot, fallback) => available ? { available: true, actions: {} } : fallback },
    '../hooks/usePluginAvailable.js': { usePluginAvailable: () => false },
    './RetainedPage.jsx': ({ active, children }) => active ? children : null,
    ...Object.fromEntries(['SearchView', 'PlaylistDetailView', 'AllPlaylistsView', 'HomeOverview', 'PlayHistoryView', 'ListeningStatsView',
      'DiscoverView', 'SettingsView', 'ArtistDetailView', 'AlbumDetailView', 'CatalogBrowserView']
      .map(name => [`./${name}.jsx`, capture(name)])),
  };
  const code = transformSync(readFileSync(new URL('./MainContent.jsx', import.meta.url), 'utf8'), { loader: 'jsx', format: 'cjs' }).code;
  const module = { exports: {} };
  new Function('require', 'module', 'exports', 'window', 'requestAnimationFrame', code)(id => {
    if (!(id in dependencies)) throw Error(`Unmocked Host dependency: ${id}`);
    return dependencies[id];
  }, module, module.exports, events, () => null);
  return { seen, returns, navigations, ui, events, get cacheInvalidations() { return cacheInvalidations; }, render(route) {
    for (const key of Object.keys(seen)) delete seen[key];
    const html = renderToStaticMarkup(React.createElement(module.exports.default, { myPlaylists: [], likedSongs: [], songsMap: new Map(),
      activePage: route.page || 'discover', activeRoute: route, onNavigate() {}, scrollContainerRef: { current: null } }));
    for (const effect of effects.splice(0)) effect();
    return html;
  } };
}

test('roam and discover URLs render the native DiscoverView without a plugin workspace regardless of installation', () => {
  for (const available of [false, true]) for (const path of ['/roam', '/discover']) {
    const view = mainContent(available), html = view.render(parsePathname(path));
    assert.match(html, /data-view="DiscoverView"/);
    assert.equal(view.seen['lazy-plugin-or-admin'], undefined);
  }
});

test('queued catalog reconciliation cannot restore the former sort or append to a different first page', async () => {
  const reads = [];
  const initial = { id: 'lang-all', type: 'library', sort: 'desc', langKey: 'all', cursor: 'old-cursor',
    pagination: { page: 1, pageSize: 30, nextCursor: 'next-page', hasMore: true, sort: 'desc' } };
  const view = mainContent(false, { initialPlaylist: initial, loadPlaylistPayload: playlist => new Promise(resolve => {
    const resolved = { ...playlist, pagination: { ...playlist.pagination, page: playlist.page, sort: playlist.sort } };
    reads.push({ playlist, resolve: songs => resolve({ playlist: resolved, songs }) });
  }) });
  view.render({ type: 'playlist', id: initial.id });
  const detail = view.seen.PlaylistDetailView;
  const announceRevision = () => view.events.dispatchEvent(new CustomEvent(catalogChanged, { detail: { changed: true, subject: 'fixture' } }));
  const firstPage = { id: 'new-first' };
  announceRevision();
  assert.equal(reads[0].playlist.sort, 'desc');
  const sort = detail.onChangeLibrarySort('asc');
  assert.equal(reads[1].playlist.cursor, null);
  await detail.onLoadMoreLibrarySongs();
  assert.equal(reads.length, 2, 'sorting owns the pending cursor and blocks a second manual read');
  reads[1].resolve([firstPage]);
  await sort;
  assert.equal(reads[2].playlist.sort, 'asc');
  reads[0].resolve([{ id: 'old-sort' }]);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(view.ui.playlistSongs, [firstPage]);
  assert.equal(view.ui.viewingPlaylistData.sort, 'asc');
  reads[2].resolve([firstPage]);
  await new Promise(resolve => setImmediate(resolve));

  const loadMore = detail.onLoadMoreLibrarySongs();
  assert.equal(reads[3].playlist.cursor, 'next-page');
  announceRevision();
  assert.equal(reads.length, 4, 'wait for the visible page request before replacing the first page');
  reads[3].resolve([{ id: 'next-song' }]);
  await loadMore;
  assert.deepEqual(view.ui.playlistSongs, [firstPage, { id: 'next-song' }]);
  assert.equal(view.ui.viewingPlaylistData.pagination.page, 2);
  assert.equal(reads.length, 4, 'keep both visible pages and invalidate cache for the next navigation');
  assert.equal(view.cacheInvalidations, 2);
});

test('classification back returns to discover even when the roam plugin is absent', () => {
  for (const available of [false, true]) {
    const view = mainContent(available);
    view.render({ type: 'explore', language: 'zh', view: 'overview' });
    view.seen.CatalogBrowserView.onBack(); assert.deepEqual(view.returns, ['/discover']);
    view.render({ type: 'page', page: 'home' });
    assert.ok(view.seen.HomeOverview);
  }
});
