import assert from 'node:assert/strict';
import test from 'node:test';
import { createBackgroundModuleHarness, flushBackgroundAsync } from '../../test/fullscreenBackgroundHarness.js';
import * as musicSources from '../../services/musicSources.js';

const nodes = tree => tree && typeof tree === 'object'
  ? [tree, ...[tree.props?.children].flat(Infinity).flatMap(nodes)] : [];
const text = tree => typeof tree === 'string' ? tree
  : [tree?.props?.children].flat(Infinity).filter(child => child != null).map(text).join('');

test('SearchSourceFilterBar hides when fewer than two sources exist and renders full names otherwise', () => {
  const selected = [];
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
    },
  });

  assert.equal(harness.render({ sources: [{ id: 'local', displayName: '本地' }], value: 'all', onChange: id => selected.push(id) }), null);

  const tree = harness.render({
    sources: [
      { id: 'local', displayName: '本地', isExternal: false, status: 'ready' },
      { id: 'youtube', displayName: 'YouTube Music', isExternal: true, status: 'ready' },
      { id: 'kugou', displayName: '酷狗音乐', isExternal: true, status: 'ready' },
    ],
    value: 'kugou',
    onChange: id => selected.push(id),
  });

  const buttons = nodes(tree).filter(node => node.type === 'button');
  assert.deepEqual(buttons.map(text), ['全部来源', '本地', 'YouTube Music', '酷狗音乐']);
  assert.equal(buttons[3].props['aria-pressed'], true);
  assert.equal(buttons[0].props['aria-pressed'], false);
  buttons[1].props.onClick();
  assert.deepEqual(selected, ['local']);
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
