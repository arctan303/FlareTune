import assert from 'node:assert/strict';
import test from 'node:test';
import { createBackgroundModuleHarness } from '../../test/fullscreenBackgroundHarness.js';

const nodes = tree => tree && typeof tree === 'object'
  ? [tree, ...[tree.props?.children].flat(Infinity).flatMap(nodes)] : [];
const text = tree => typeof tree === 'string' ? tree
  : [tree?.props?.children].flat(Infinity).filter(child => child != null).map(text).join('');

function fixture() {
  return createBackgroundModuleHarness({
    file: new URL('./RecentSearchCard.jsx', import.meta.url),
    globals: {},
    modules: {
      '../../i18n/index.js': { t: (value, args = {}) => value.replace(/\{p0\}/gu, args.p0 ?? '') },
      'lucide-react': { Disc: 'disc', User: 'user', X: 'x' },
      '../LazyImage': 'image',
      '../../utils/musicSource.js': {
        isExternalEntity: item => Boolean(item?.source && item.source !== 'local' && item.source !== 'r2'),
        parseEntitySource: item => item?.source || (/^trk_kugou_/u.test(item?.id || '') ? 'kugou' : /^trk_youtube_/u.test(item?.id || '') ? 'youtube' : /^trk_loc_/u.test(item?.id || '') ? 'local' : null),
      },
      '../../utils/catalogIdentity.js': { shortSourceLabel: source => ({ local: '本地', youtube: 'YT', kugou: 'KG' }[source] || source || '') },
      '../../services/authenticatedFetch.js': { authenticatedFetch: async () => ({ json: async () => ({ data: { photos: [] } }) }) },
      '../../hooks/useArtistPhotos.js': { getArtistPhotoApiBase: () => '', ARTIST_PHOTO_CACHE: new Map(), preloadAndDecodeImage: () => {} },
    },
  });
}

test('RecentSearchCard labels saved songs and artists with their source', () => {
  const harness = fixture();
  const songTree = harness.render({ item: { type: 'song', id: 'trk_kugou_321', title: '晴天', artist: '周杰伦' } });
  assert.ok(text(songTree).includes('歌曲 · 周杰伦 · KG'));
  const artistTree = harness.render({ item: { type: 'artist', id: 'art_youtube_UC1', name: '周杰伦', source: 'youtube' } });
  assert.ok(text(artistTree).includes('歌手 · YT'));
  const localTree = harness.render({ item: { type: 'song', id: 'trk_loc_1', title: '本地', artist: '歌手', source: 'local' } });
  assert.ok(text(localTree).includes('歌曲 · 歌手 · 本地'));
  const hiddenSong = harness.render({ item: { type: 'song', id: 'trk_kugou_321', title: '晴天', artist: '周杰伦' }, showSource: false });
  assert.equal(text(hiddenSong).includes('KG'), false);
  const hiddenArtist = harness.render({ item: { type: 'artist', id: 'art_youtube_UC1', name: '周杰伦', source: 'youtube' }, showSource: false });
  assert.equal(text(hiddenArtist).includes('YT'), false);
  harness.unmount();
});
