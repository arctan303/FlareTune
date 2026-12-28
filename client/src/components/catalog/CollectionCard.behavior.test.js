import assert from 'node:assert/strict';
import test from 'node:test';
import { createBackgroundModuleHarness } from '../../test/fullscreenBackgroundHarness.js';

const nodes = tree => tree && typeof tree === 'object'
  ? [tree, ...[tree.props?.children].flat(Infinity).flatMap(nodes)] : [];
const text = tree => typeof tree === 'string' ? tree
  : [tree?.props?.children].flat(Infinity).filter(child => child != null).map(text).join('');

const collectionCardMock = props => ({ type: 'mocked-collection-card', props });

function cardFixture({ showSourceBadges = true } = {}) {
  return createBackgroundModuleHarness({
    file: new URL('./CollectionCard.jsx', import.meta.url),
    modules: {
      '../../i18n/index.js': { t: (value, args = {}) => value.replace(/\{p0\}/gu, args.p0 ?? '') },
      'lucide-react': { User: 'user' },
      '../LazyImage.jsx': 'image',
      '../PlaylistCover.jsx': 'cover',
      '../../utils.js': { resolveCoverUrl: value => value },
      '../../utils/catalogIdentity.js': { shortSourceLabel: source => ({ local: '本地', youtube: 'YT', kugou: 'KG' }[source] ?? source ?? '') },
      '../../store/sourceBadgePreference.js': { useShowSourceBadges: () => showSourceBadges },
    },
  });
}

function gridFixture() {
  return createBackgroundModuleHarness({
    file: new URL('./AlbumPreviewGrid.jsx', import.meta.url),
    modules: { './CollectionCard.jsx': { __esModule: true, default: collectionCardMock } },
    globals: { window: { addEventListener() {}, removeEventListener() {} } },
  });
}

test('CollectionCard shows the album source label only when showSource allows it', () => {
  const harness = cardFixture();
  const album = { id: 'alb_kugou_1', title: '叶惠美', artist: '周杰伦', source: 'kugou' };
  assert.ok(text(harness.render({ kind: 'album', item: album })).includes('KG'));
  assert.equal(text(harness.render({ kind: 'album', item: album, showSource: false })).includes('KG'), false);
  assert.equal(text(harness.render({ kind: 'playlist', item: { id: 'p', name: 'Mix', songCount: 2 } })).includes('KG'), false);
  harness.unmount();
});

test('CollectionCard respects showSourceBadges preference unless alwaysShowSource is set', () => {
  const harness = cardFixture({ showSourceBadges: false });
  const album = { id: 'alb_kugou_1', title: '叶惠美', artist: '周杰伦', source: 'kugou' };
  assert.equal(text(harness.render({ kind: 'album', item: album })).includes('KG'), false);
  assert.ok(text(harness.render({ kind: 'album', item: album, alwaysShowSource: true })).includes('KG'));
  harness.unmount();
});

test('AlbumPreviewGrid forwards showSource and alwaysShowSource to album cards', () => {
  const harness = gridFixture();
  const albums = [{ id: 'alb_kugou_1', title: 'A', source: 'kugou' }];
  const visible = nodes(harness.render({ albums, showSource: true, alwaysShowSource: true, onOpen() {} }))
    .find(node => node.type === collectionCardMock);
  assert.equal(visible.props.showSource, true);
  assert.equal(visible.props.alwaysShowSource, true);
  const hidden = nodes(harness.render({ albums, showSource: false, onOpen() {} }))
    .find(node => node.type === collectionCardMock);
  assert.equal(hidden.props.showSource, false);
  assert.equal(hidden.props.alwaysShowSource, false);
  harness.unmount();
});
