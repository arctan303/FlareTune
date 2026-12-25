import assert from 'node:assert/strict';
import test from 'node:test';
import { createBackgroundModuleHarness, flushBackgroundAsync } from '../test/fullscreenBackgroundHarness.js';
import { AUDIO_QUALITY_STORAGE_KEY } from '../../../shared/audioQuality.js';

const nodes = tree => tree && typeof tree === 'object'
  ? [tree, ...[tree.props?.children].flat(Infinity).flatMap(nodes)] : [];
const text = tree => typeof tree === 'string' ? tree
  : [tree?.props?.children].flat(Infinity).filter(child => child != null).map(text).join('');
const selectByLabel = (tree, label) => nodes(tree).find(node => node.type === 'select' && node.props['aria-label'] === label);

async function fixture(sources, { stored } = {}) {
  const map = new Map();
  if (stored !== undefined) map.set(AUDIO_QUALITY_STORAGE_KEY, stored);
  const preferenceChanges = [];
  const harness = createBackgroundModuleHarness({
    file: new URL('./ListeningPreferences.jsx', import.meta.url),
    exportName: 'ListeningPreferenceRows',
    globals: {
      AbortController,
      AbortSignal,
      localStorage: {
        getItem: key => map.get(key) ?? null,
        setItem: (key, value) => map.set(key, String(value)),
      },
    },
    modules: {
      '../i18n/index.js': { t: value => value },
      '../store/useListeningPreferences.js': {
        useListeningPreferences: () => ({
          preferences: { songClickAction: 'insert', showLyricInterludes: false },
          loading: false,
          saving: false,
          status: null,
          change: (field, value) => preferenceChanges.push([field, value]),
        }),
      },
      '../store/useUIStore.js': {
        useUIStore: selector => selector({ authSession: { authenticated: true, user: { accountId: 'acc-1' } } }),
      },
      '../services/catalogRead.js': { readEnabledSources: async () => sources },
      '../hooks/useMusicSourcesRevision.js': { useMusicSourcesRevision: () => 0 },
      './SelectControl.jsx': 'select',
    },
  });
  harness.render();
  await flushBackgroundAsync();
  return { harness, map, preferenceChanges };
}

test('online source audio quality is hidden for a local-only instance', async () => {
  const { harness } = await fixture([{ id: 'local', isExternal: false, connected: true }]);
  const tree = harness.render();
  assert.equal(selectByLabel(tree, '在线音源音质'), undefined);
  assert.equal(text(tree).includes('在线音源音质'), false);
  harness.unmount();
});

test('online source audio quality defaults to high, persists only locally, and does not sync to the server', async () => {
  const { harness, map, preferenceChanges } = await fixture([
    { id: 'local', isExternal: false, connected: true },
    { id: 'youtube', isExternal: true, connected: true },
  ]);
  let tree = harness.render();
  const select = selectByLabel(tree, '在线音源音质');
  assert.ok(select, 'external sources expose the local quality selector');
  assert.equal(select.props.value, 'high');
  assert.deepEqual(
    nodes(select).filter(node => node.type === 'option').map(option => [option.props.value, text(option)]),
    [['standard', '标准'], ['high', '高品质'], ['lossless', '无损']],
  );
  assert.equal(text(tree).includes('仅保存在当前设备'), false);
  assert.equal(text(tree).includes('从下一首生效'), false);

  select.props.onChange({ target: { value: 'lossless' } });
  tree = harness.render();
  assert.equal(selectByLabel(tree, '在线音源音质').props.value, 'lossless');
  assert.equal(map.get(AUDIO_QUALITY_STORAGE_KEY), 'lossless');
  assert.deepEqual(preferenceChanges, [], 'changing quality must not issue account preference PATCH requests');

  select.props.onChange({ target: { value: 'hi-res' } });
  assert.equal(selectByLabel(harness.render(), '在线音源音质').props.value, 'lossless');
  harness.unmount();
});

test('stored local quality preference is restored on remount', async () => {
  const { harness } = await fixture([
    { id: 'local', isExternal: false },
    { id: 'kugou', isExternal: true, connected: false },
  ], { stored: 'standard' });
  const tree = harness.render();
  const select = selectByLabel(tree, '在线音源音质');
  assert.ok(select);
  assert.equal(select.props.value, 'standard');
  harness.unmount();
});
