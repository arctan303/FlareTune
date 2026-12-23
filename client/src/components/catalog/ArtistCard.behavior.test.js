import assert from 'node:assert/strict';
import test from 'node:test';
import { createBackgroundModuleHarness } from '../../test/fullscreenBackgroundHarness.js';

const nodes = tree => tree && typeof tree === 'object'
  ? [tree, ...[tree.props?.children].flat(Infinity).flatMap(nodes)] : [];
const text = tree => typeof tree === 'string' ? tree
  : [tree?.props?.children].flat(Infinity).filter(child => child != null).map(text).join('');

function fixture() {
  return createBackgroundModuleHarness({
    file: new URL('./ArtistCard.jsx', import.meta.url),
    globals: {},
    modules: {
      '../../i18n/index.js': { t: (value, args = {}) => value.replace(/\{p0\}/gu, args.p0 ?? '') },
      'lucide-react': { User: 'user' },
      '../LazyImage.jsx': 'image',
      '../../utils.js': { resolveCoverUrl: value => value },
      '../../hooks/useArtistCardPhoto.js': { useArtistCardPhoto: () => ({ containerRef: { current: null }, photoUrl: null }) },
      '../../utils/catalogIdentity.js': { shortSourceLabel: source => ({ local: '本地', youtube: 'YT', kugou: 'KG' }[source] || source || '') },
    },
  });
}

test('ArtistCard shows the short source label even for merged artist cards', () => {
  const harness = fixture();
  const merged = { id: 'art_youtube_UC1', source: 'youtube', name: '周杰伦', songCount: 3, merged: true };
  assert.equal(text(harness.render({ artist: merged })).includes('YT · 3 首歌曲'), true);
  assert.equal(text(harness.render({ artist: { ...merged, source: 'kugou' } })).includes('KG · 3 首歌曲'), true);
  assert.equal(text(harness.render({ artist: merged, showSource: false })).includes('YT'), false);
  harness.unmount();
});

test('ArtistCard summarizes every source of a group artist', () => {
  const harness = fixture();
  const group = {
    id: 'art_grp_123e4567-e89b-42d3-a456-426614174000', source: null,
    sources: ['local', 'kugou'], name: '周杰伦', songCount: 3, merged: true,
  };
  assert.equal(text(harness.render({ artist: group })).includes('本地 · KG · 3 首歌曲'), true);
  assert.equal(text(harness.render({ artist: { ...group, sources: ['kugou'] } })).includes('KG · 3 首歌曲'), true);
  const hidden = text(harness.render({ artist: group, showSource: false }));
  assert.equal(hidden.includes('KG'), false);
  assert.equal(hidden.includes('本地'), false);
  assert.equal(hidden.includes('3 首歌曲'), true);
  harness.unmount();
});
