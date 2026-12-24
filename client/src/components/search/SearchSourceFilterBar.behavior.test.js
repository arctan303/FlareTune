import assert from 'node:assert/strict';
import test from 'node:test';
import { createBackgroundModuleHarness, flushBackgroundAsync } from '../../test/fullscreenBackgroundHarness.js';
import * as musicSources from '../../services/musicSources.js';

const nodes = tree => tree && typeof tree === 'object'
  ? [tree, ...[tree.props?.children].flat(Infinity).flatMap(nodes)] : [];
const text = tree => typeof tree === 'string' ? tree
  : [tree?.props?.children].flat(Infinity).filter(child => child != null).map(text).join('');

test('SearchSourceFilterBar hides when fewer than two sources exist and renders unified dropdown button', () => {
  const harness = createBackgroundModuleHarness({
    file: new URL('./SearchSourceFilterBar.jsx', import.meta.url),
    globals: {},
    modules: {
      '../../i18n/index.js': { t: value => value, useLocale: () => 'zh' },
      '../../services/catalogRead.js': { readEnabledSources: async () => [] },
      '../../hooks/useMusicSourcesRevision.js': { useMusicSourcesRevision: () => 0 },
      '../../utils/catalogIdentity.js': {
        SOURCE_LABELS: { youtube: 'YouTube Music', kugou: '酷狗音乐' },
        sourceLabel: id => ({ youtube: 'YouTube Music', kugou: '酷狗音乐', local: '本地曲库' }[id] || id),
      },
      '../ArtistSourceFilterButton.jsx': {
        SourceFilterMenuButton: function MockMenuButton(props) {
          return { type: 'mock-menu-button', props };
        },
      },
    },
  });

  const sources = [
    { id: 'local', displayName: '本地', isExternal: false, status: 'ready' },
    { id: 'kugou', displayName: '酷狗音乐', isExternal: true, status: 'ready' },
  ];
  const onChange = () => {};
  const onRetry = () => {};
  const warningMap = { kugou: 'timeout' };
  const tree = harness.render({ sources, value: 'kugou', onChange, warningMap, onRetry, compact: true });
  assert.equal(tree.props.sources, sources);
  assert.equal(tree.props.value, 'kugou');
  assert.equal(tree.props.onChange, onChange);
  assert.equal(tree.props.warningMap, warningMap);
  assert.equal(tree.props.onRetry, onRetry);
  assert.equal(tree.props.compact, true);
  harness.unmount();
});

test('SourceFilterMenuButton hides for <2 sources, shows active short label, warning status, and targeted retry', () => {
  const selected = [];
  let retried = 0;
  const harness = createBackgroundModuleHarness({
    file: new URL('../ArtistSourceFilterButton.jsx', import.meta.url),
    exportName: 'SourceFilterMenuButton',
    globals: {},
    modules: {
      'lucide-react': {
        Check: () => null,
        ListFilter: () => null,
        RotateCw: () => null,
      },
      '../i18n/index.js': {
        t: (value, params) => params ? value.replace('{p0}', params.p0) : value,
        useLocale: () => 'zh',
      },
      '../utils/catalogIdentity.js': {
        SOURCE_LABELS: { youtube: 'YouTube Music', kugou: '酷狗音乐' },
        shortSourceLabel: id => ({ local: 'R2', r2: 'R2', youtube: 'YT', kugou: 'KG' }[id] || id),
        sourceLabel: id => ({ youtube: 'YouTube Music', kugou: '酷狗音乐', local: '本地曲库' }[id] || id),
      },
      '../utils/playerMenuKeyboard.js': { handlePlayerMenuKeyDown: () => {} },
      './catalog/FloatingTrackMenu.jsx': {
        default: 'menu',
      },
    },
  });

  assert.equal(harness.render({ sources: [{ id: 'local', displayName: '本地' }], value: 'all', onChange: () => {} }), null);

  const sources = [
    { id: 'local', displayName: '本地' },
    { id: 'youtube', displayName: 'YouTube Music' },
    { id: 'kugou', displayName: '酷狗音乐' },
  ];
  let tree = harness.render({
    sources,
    value: 'kugou',
    warningMap: { youtube: 'YouTube Music 搜索超时' },
    onChange: id => selected.push(id),
    onRetry: () => { retried += 1; },
  });
  let trigger = nodes(tree).find(node => node.type === 'button');
  assert.equal(text(trigger), 'KG');

  trigger.props.onClick();
  tree = harness.render();
  const menu = nodes(tree).find(node => node.type === 'menu' || node.type?.default === 'menu');
  const menuButtons = nodes(menu).filter(node => node.type === 'button');
  assert.equal(menuButtons.length, 5); // all + 3 sources + retry
  assert.match(text(menuButtons[2]), /YouTube Music.*超时/);
  assert.equal(text(menuButtons[4]), '重试 YouTube Music');

  menuButtons[1].props.onClick({ stopPropagation() {} });
  assert.deepEqual(selected, ['local']);

  tree = harness.render();
  trigger = nodes(tree).find(node => node.type === 'button');
  trigger.props.onClick();
  tree = harness.render();
  const retryBtn = nodes(tree).filter(node => node.type === 'button' && node.props?.role === 'menuitem')[0];
  retryBtn.props.onClick({ stopPropagation() {} });
  assert.equal(retried, 1);
  harness.unmount();
});

test('SourceFilterMenuButton merges sort and source groups without changing trigger geometry or label rules', () => {
  const selectedSources = [];
  const sortClicks = [];
  const harness = createBackgroundModuleHarness({
    file: new URL('../ArtistSourceFilterButton.jsx', import.meta.url),
    exportName: 'SourceFilterMenuButton',
    globals: {},
    modules: {
      'lucide-react': { Check: 'check-icon', ListFilter: 'list-filter-icon', RotateCw: 'rotate-icon' },
      '../i18n/index.js': { t: (value, params) => params ? value.replace('{p0}', params.p0) : value, useLocale: () => 'zh' },
      '../utils/catalogIdentity.js': {
        SOURCE_LABELS: { youtube: 'YouTube Music', kugou: '酷狗音乐' },
        shortSourceLabel: id => ({ local: 'R2', youtube: 'YT', kugou: 'KG' }[id] || id),
        sourceLabel: id => ({ youtube: 'YouTube Music', kugou: '酷狗音乐', local: '本地曲库' }[id] || id),
      },
      '../utils/playerMenuKeyboard.js': { handlePlayerMenuKeyDown: () => {} },
      './catalog/FloatingTrackMenu.jsx': { default: 'menu' },
    },
  });

  const sortOptions = [
    { key: 'desc', label: '最新收录', checked: true, onClick: () => sortClicks.push('desc') },
    { key: 'asc', label: '最早收录', checked: false, onClick: () => sortClicks.push('asc') },
  ];
  // Sort alone works even with fewer than two sources and keeps filter icon.
  let tree = harness.render({ sources: ['local'], value: 'all', sortOptions });
  let trigger = nodes(tree).find(node => node.type === 'button');
  assert.ok(trigger.props.className.includes('app-section-icon-btn'));
  assert.ok(!trigger.props.className.includes('is-active'));
  assert.equal(nodes(trigger).some(node => node.type === 'list-filter-icon'), true);
  trigger.props.onClick();
  tree = harness.render();
  let radios = nodes(tree).filter(node => node.props?.role === 'menuitemradio');
  assert.equal(radios.length, 2);
  assert.equal(nodes(tree).some(node => node.props?.role === 'separator'), false);
  radios[1].props.onClick({ stopPropagation() {} });
  assert.deepEqual(sortClicks, ['asc']);
  assert.equal(nodes(harness.render()).some(node => node.type === 'menu' || node.type?.default === 'menu'), false);

  // Both groups render with headings + separator; picked source shows short label inside the same 34px circle class.
  const sources = ['local', 'youtube', 'kugou'];
  tree = harness.render({ sources, value: 'youtube', onChange: id => selectedSources.push(id), sortOptions });
  trigger = nodes(tree).find(node => node.type === 'button');
  assert.equal(text(trigger), 'YT');
  assert.match(trigger.props.className, /app-section-icon-btn.*is-active/);
  trigger.props.onClick();
  tree = harness.render();
  assert.ok(nodes(tree).some(node => node.props?.role === 'separator'));
  const headings = nodes(tree).filter(node => node.props?.className === 'action-filter-menu__heading').map(node => text(node));
  assert.deepEqual(headings, ['排序方式', '按音源筛选']);
  radios = nodes(tree).filter(node => node.props?.role === 'menuitemradio');
  assert.equal(radios.length, 6); // 2 sort + 全部来源 + 3 sources
  assert.equal(radios[0].props['aria-checked'], true);
  assert.ok(nodes(radios[0]).some(node => node.type === 'check-icon'));
  radios[5].props.onClick({ stopPropagation() {} });
  assert.deepEqual(selectedSources, ['kugou']);
  harness.unmount();
});

test('useEnabledSearchSources refreshes on source change and degrades gracefully on error', async () => {
  let step = 0;
  const harness = createBackgroundModuleHarness({
    file: new URL('./SearchSourceFilterBar.jsx', import.meta.url),
    exportName: 'useEnabledSearchSources',
    globals: { AbortController },
    modules: {
      '../../i18n/index.js': { t: value => value, useLocale: () => 'zh' },
      '../services/musicSources.js': musicSources,
      '../../services/catalogRead.js': {
        readEnabledSources: async () => {
          step += 1;
          if (step === 1) throw new Error('network error');
          return [
            { id: 'local', displayName: '本地' },
            { id: 'kugou', displayName: '酷狗音乐' },
          ];
        },
      },
      '../ArtistSourceFilterButton.jsx': { SourceFilterMenuButton: () => null },
    },
    render: (exports, props) => exports.useEnabledSearchSources(props.authenticated, props.accountId),
  });

  harness.render({ authenticated: true, accountId: 'u1' });
  await flushBackgroundAsync();
  let state = harness.render();
  assert.deepEqual(JSON.parse(JSON.stringify(state)), { sources: [], loaded: false });

  musicSources.notifyMusicSourcesChanged('kugou');
  harness.render();
  await flushBackgroundAsync();
  state = harness.render();
  assert.equal(state.loaded, true);
  assert.deepEqual(Array.from(state.sources, item => item.id), ['local', 'kugou']);
  harness.unmount();
});
