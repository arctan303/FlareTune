import assert from 'node:assert/strict';
import test from 'node:test';
import { createBackgroundModuleHarness } from '../../test/fullscreenBackgroundHarness.js';

const nodes = tree => tree && typeof tree === 'object'
  ? [tree, ...[tree.props?.children].flat(Infinity).flatMap(nodes)] : [];
const text = tree => typeof tree === 'string' ? tree
  : [tree?.props?.children].flat(Infinity).filter(child => child != null).map(text).join('');

function fixture({ showSourceBadges = true } = {}) {
  return createBackgroundModuleHarness({
    file: new URL('./ArtistCard.jsx', import.meta.url),
    globals: {},
    modules: {
      '../../i18n/index.js': { t: (value, args = {}) => value.replace(/\{p0\}/gu, args.p0 ?? '') },
      'lucide-react': { User: 'user' },
      '../LazyImage.jsx': 'image',
      '../../utils.js': { resolveCoverUrl: value => value },
      '../../utils/catalogIdentity.js': { shortSourceLabel: source => ({ local: 'R2', r2: 'R2', youtube: 'YT', kugou: 'KG' }[source] || source || '') },
      '../../store/sourceBadgePreference.js': { useShowSourceBadges: () => showSourceBadges },
    },
  });
}

test('ArtistCard shows only the artist name for merged and group artists', () => {
  const harness = fixture();
  const merged = { id: 'art_youtube_UC1', source: 'youtube', name: '周杰伦', songCount: 3, merged: true };
  assert.equal(text(harness.render({ artist: merged })), '周杰伦');
  const group = {
    id: 'art_grp_123e4567-e89b-42d3-a456-426614174000', source: null,
    sources: ['local', 'youtube'], name: '凤凰传奇', songCount: 3,
  };
  assert.equal(text(harness.render({ artist: group })), '凤凰传奇');
  assert.equal(text(harness.render({ artist: { ...group, sources: ['kugou'] } })), '凤凰传奇');
  harness.unmount();
});

test('ArtistCard shows only the short source label for single-source artists when showSource is enabled', () => {
  const harness = fixture();
  const kgArtist = { id: 'art_kugou_123', source: 'kugou', name: '凤凰传奇', songCount: 1134 };
  assert.equal(text(harness.render({ artist: kgArtist })), '凤凰传奇KG');
  assert.equal(text(harness.render({ artist: { ...kgArtist, source: 'youtube' } })), '凤凰传奇YT');
  assert.equal(text(harness.render({ artist: { ...kgArtist, source: 'local' } })), '凤凰传奇R2');
  assert.equal(text(harness.render({ artist: kgArtist, showSource: false })), '凤凰传奇');
  harness.unmount();
});

test('ArtistCard respects showSourceBadges preference unless alwaysShowSource is set', () => {
  const harness = fixture({ showSourceBadges: false });
  const kgArtist = { id: 'art_kugou_123', source: 'kugou', name: '凤凰传奇', songCount: 1134 };
  assert.equal(text(harness.render({ artist: kgArtist })), '凤凰传奇');
  assert.equal(text(harness.render({ artist: kgArtist, alwaysShowSource: true })), '凤凰传奇KG');
  harness.unmount();
});
