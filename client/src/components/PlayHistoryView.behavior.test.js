import assert from 'node:assert/strict';
import test from 'node:test';
import { createBackgroundModuleHarness, flushBackgroundAsync } from '../test/fullscreenBackgroundHarness.js';
import { hydrateSong, isPlayableSong } from '../utils.js';

const flatten = tree => {
  if (!tree || typeof tree !== 'object') return [];
  const p = tree.props || {};
  const extra = [p.topRight, p.cover, p.titleNode, p.subtitleNode, p.metaNode, p.actions, p.mainHeader, p.children];
  return [tree, ...extra.flat(Infinity).flatMap(flatten)];
};
const identity = value => value;
const asStore = state => Object.assign(select => select(state), { getState: () => state });

function historyView(overrides = {}) {
  const calls = [], messages = [], confirmations = [];
  const track = { id: 'song', title: 'Sunny', audio_url: '/song' };
  const state = {
    subject: 'owner', revision: 9, historyError: false, history: [track],
    artistHistory: [{ id: 'artist', name: 'Jay', playedAt: 123 }],
    collectionHistory: [{ kind: 'playlist', id: 'mix', title: 'My mix', source: 'local', playedAt: 456 },
      { kind: 'album', id: 'record', title: 'Album', playedAt: 789 }],
    pastQueues: [{ id: 'past', songs: [track], savedAt: 100 }],
    clearPastQueues: () => calls.push('queues'),
    refreshHistory: async options => calls.push(['read', options.force, options.revision]),
    ...overrides,
  };
  const stats = { ownerSubject: 'owner', pendingQueue: [], historyRevision: 9,
    flushQueue: async () => { calls.push('post'); stats.historyRevision++; } };
  const player = { playlist: [], playSong: (first, songs) => calls.push(['play', first.id, Array.from(songs, s => s.id)]) };
  const harness = createBackgroundModuleHarness({
    file: new URL('./PlayHistoryView.jsx', import.meta.url),
    modules: {
      '../i18n/index.js': { t: identity, useLocale() {}, localizeUnknownArtist: identity, localizeUnknownTitle: identity },
      'lucide-react': {}, '../utils.js': { hydrateSong, isPlayableSong, resolveCoverUrl: value => value || '' },
      '../store/usePlayerStore.js': { usePlayerStore: asStore(player) },
      '../store/usePlayHistoryStore.js': { usePlayHistoryStore: asStore(state), formatRelativeTime: value => 'at ' + value },
      '../store/usePlayStatsStore.js': { usePlayStatsStore: asStore(stats) },
      '../store/useUIStore.js': { showToast: value => messages.push(value), useUIStore: asStore({
        openArtistDrawer: artist => calls.push(['artist', artist.id]),
      }) },
      '../utils/navigation.js': { formatPath: x => x.type + '/' + x.id, syncBrowserHistory: path => calls.push(path) },
      '../services/playerActions.js': { playFromDiscovery: player.playSong },
      './TrackRow.jsx': 'track', './PageBackButton.jsx': 'back', './LazyImage.jsx': 'image', './catalog/BatchSongBar.jsx': 'batch',
      './catalog/CollectionDetailPage.jsx': 'collection-detail-page',
      './catalog/CatalogSkeleton.jsx': 'skeleton',
      './catalog/ActionCircleButton.jsx': 'action-btn',
    },
    globals: { window: { confirm: text => { confirmations.push(text); return true; } } },
  });
  const nodes = () => flatten(harness.render({ onOpenPlaylist: entry => calls.push(['playlist', entry.id]) }));
  const all = type => nodes().filter(node => node.type === type).map(node => node.props);
  const button = className => all('button').filter(btn => btn.className === className);
  const tab = key => all('button').find(btn => btn.role === 'tab' && btn.key === key).onClick();
  const clear = () => button('play-history-page__clear')[0].onClick();
  return { calls, messages, confirmations, all, button, tab, clear, state, stats, unmount: harness.unmount };
}

test('history enters after flushing its own pending events and shows only the credited entry time', async () => {
  const view = historyView();
  view.stats.pendingQueue.push({ event_id: 'event' });
  assert.equal(view.all('track').length, 1);
  await flushBackgroundAsync();
  assert.deepEqual(view.calls, ['post', ['read', false, 10]]);
  view.tab('artists');
  assert.ok(view.all('span').some(span => span.children.includes('at 123')));
  view.button('history-entity-row__main')[0].onClick();
  view.tab('collections');
  for (const button of view.button('history-entity-row__main')) button.onClick();
  assert.deepEqual(view.calls.slice(2), [['artist', 'artist'], ['playlist', 'mix'], 'album/record']);
  view.tab('queues');
  view.clear();
  assert.equal(view.calls.at(-1), 'queues');
  assert.deepEqual(view.confirmations, ['确定要清空历史队列记录吗？']);
  view.unmount();
});

test('clearing waits for success, warns on a conflict, and suppresses retired account results', async () => {
  const deferred = Promise.withResolvers();
  const view = historyView({ clearHistory: () => deferred.promise });
  view.clear();
  assert.deepEqual(view.messages, []);
  deferred.resolve({ ok: false, conflict: true });
  await flushBackgroundAsync();
  assert.deepEqual(view.messages, ['播放历史已更新，请核对后重试。']);
  view.state.clearHistory = async () => ({ ok: true });
  view.clear();
  await flushBackgroundAsync();
  assert.equal(view.messages.at(-1), '已清空播放历史');
  view.clear();
  view.state.subject = 'other';
  await flushBackgroundAsync();
  assert.equal(view.messages.length, 2);
  view.state.historySaving = true;
  assert.equal(view.button('play-history-page__clear')[0].disabled, true);
  assert.equal(view.all('track')[0].onRemove, undefined);
  view.unmount();
});

test('a failed refresh shows retry without contradictory empty text or a broken play-all action', () => {
  const view = historyView({ history: [], historyError: true });
  assert.equal(view.all('p').length, 1);
  assert.equal(view.all('p')[0].children[0], '播放历史同步失败');
  view.button('app-section-link ml-2')[0].onClick();
  assert.deepEqual(view.calls[0], ['read', true, undefined]);
  view.state.historyError = false;
  view.state.historyLoading = true;
  assert.equal(view.all('skeleton').length, 1);
  view.state.historyLoading = false;
  assert.equal(view.all('p')[0].children[0], '暂无播放历史');
  view.state.history = [{ id: 'gone' }, { id: 'ok', audio_url: '/ok' }];
  view.all('button').find(btn => btn['aria-label'] === '播放全部').onClick();
  assert.deepEqual(view.calls.at(-1), ['play', 'ok', ['ok']]);
  view.unmount();
});

test('history track rows show source labels only when the list mixes sources', () => {
  const mixed = historyView({ history: [
    { id: 'trk_youtube_abc12345678', source: 'youtube', title: 'YT', artist: 'A', audio_url: '/yt' },
    { id: 'trk_loc_1', source: 'local', title: 'Local', artist: 'B', audio_url: '/loc' },
  ] });
  assert.equal(mixed.all('track')[0].showTrackSource, true);
  mixed.unmount();
  const single = historyView({ history: [
    { id: 'trk_loc_1', source: 'local', title: 'Local', artist: 'B', audio_url: '/loc' },
  ] });
  assert.equal(single.all('track')[0].showTrackSource, false);
  single.unmount();
});
