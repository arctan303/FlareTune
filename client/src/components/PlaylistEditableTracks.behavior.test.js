import assert from 'node:assert/strict';
import test from 'node:test';
import { createBackgroundModuleHarness } from '../test/fullscreenBackgroundHarness.js';
import * as musicSource from '../utils/musicSource.js';

const nodes = tree => Array.isArray(tree) ? tree.flat(Infinity).flatMap(nodes)
  : tree && typeof tree === 'object' ? [tree, ...[tree.props?.children].flat(Infinity).flatMap(nodes)] : [];
const text = tree => Array.isArray(tree) ? tree.map(text).join('') : typeof tree === 'string' ? tree
  : [tree?.props?.children].flat(Infinity).filter(child => child != null).map(text).join('');

function fixture() {
  return createBackgroundModuleHarness({
    file: new URL('./PlaylistEditableTracks.jsx', import.meta.url),
    modules: {
      '../utils/catalogIdentity.js': { trackSourceLabel: song => ({ local: '本地', youtube: 'YT', kugou: 'KG' }[song?.source] || '') },
      '../utils/musicSource.js': musicSource,
      '../i18n/index.js': { t: (value, args = {}) => value.replace(/\{p0\}/gu, args.p0 ?? ''), localizeUnknownArtist: value => value },
      'lucide-react': { Trash2: 'trash' },
      './LazyImage.jsx': 'image',
    },
  });
}

test('PlaylistEditableTracks shows source labels only for mixed-source drafts', () => {
  const harness = fixture();
  const base = { title: '晴天', artist: '周杰伦', album: '', audio_url: '/a' };
  const mixed = harness.render({ songs: [
    { ...base, id: 'trk_loc_1', source: 'local' },
    { ...base, id: 'trk_kugou_1', source: 'kugou' },
  ], onRemoveSong() {} });
  assert.ok(text(mixed).includes('KG'));
  assert.ok(text(mixed).includes('本地'));
  const single = harness.render({ songs: [
    { ...base, id: 'trk_loc_1', source: 'local' },
    { ...base, id: 'trk_loc_2', source: 'local' },
  ], onRemoveSong() {} });
  assert.equal(text(single).includes('本地'), false);
  harness.unmount();
});

test('PlaylistEditableTracks hides source labels when local source badge preference is off', () => {
  const base = { title: '晴天', artist: '周杰伦', album: '', audio_url: '/a' };
  const harness = createBackgroundModuleHarness({
    file: new URL('./PlaylistEditableTracks.jsx', import.meta.url),
    modules: {
      '../utils/catalogIdentity.js': { trackSourceLabel: song => ({ local: '本地', youtube: 'YT', kugou: 'KG' }[song?.source] || '') },
      '../utils/musicSource.js': musicSource,
      '../store/sourceBadgePreference.js': { useShowSourceBadges: () => false },
      '../i18n/index.js': { t: (value, args = {}) => value.replace(/\{p0\}/gu, args.p0 ?? ''), localizeUnknownArtist: value => value },
      'lucide-react': { Trash2: 'trash' },
      './LazyImage.jsx': 'image',
    },
  });
  const mixed = harness.render({ songs: [
    { ...base, id: 'trk_loc_1', source: 'local' },
    { ...base, id: 'trk_kugou_1', source: 'kugou' },
  ], onRemoveSong() {} });
  assert.equal(text(mixed).includes('KG'), false);
  assert.equal(text(mixed).includes('本地'), false);
  harness.unmount();
});
