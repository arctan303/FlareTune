import assert from 'node:assert/strict';
import test from 'node:test';
import { createBackgroundModuleHarness } from '../test/fullscreenBackgroundHarness.js';

function trackRow() {
  return createBackgroundModuleHarness({ file: new URL('./TrackRow.jsx', import.meta.url), globals: {}, modules: {
    '../i18n/index.js': { t: value => value, useLocale: () => 'zh', localizeUnknownArtist: value => value,
      localizeUnknownTitle: value => value, formatPlayCount: value => value },
    'lucide-react': {}, './LazyImage': 'image', './catalog/SongActionsMenu.jsx': 'menu',
    '../store/usePlayerStore': { usePlayerStore: select => select({ isBuffering: false }) },
    '../hooks/usePageActivity.js': { usePageActivity: () => true },
  } });
}

const song = { id: 'trk_youtube_abcd1234567', source: 'youtube', title: '晴天', artist: '周杰伦', album: '葉惠美',
  audio_url: '/media/tracks/trk_youtube_abcd1234567', availability: { status: 'available' } };
const children = element => element?.props?.children?.flat(Infinity) ?? [];
const metadata = element => String(element?.props?.className || '').includes('track-row__meta')
  ? element : children(element).map(metadata).find(Boolean);
const mainAction = element => element?.props?.className === 'track-row__main-action'
  ? element : children(element).map(mainAction).find(Boolean);
const text = node => typeof node === 'string' ? node : children(node).map(text).join('');

test('artist song rows display the album in compact and detail layouts', () => {
  const row = trackRow();
  for (const variant of ['featured', 'detail']) {
    const value = text(metadata(row.render({ song, variant, preferAlbum: true, index: 0 })));
    assert.match(value, /周杰伦.*葉惠美/u);
    assert.doesNotMatch(value, /YouTube Music|\bYT\b/u);
    assert.equal(text(metadata(row.render({ song: { ...song, album: '' }, variant, preferAlbum: true, index: 0 }))), '周杰伦');
  }
  row.unmount();
});

test('mixed-source preview rows show short source labels for external providers', () => {
  const row = trackRow();
  assert.equal(text(metadata(row.render({ song }))), '周杰伦 · YT');
  assert.equal(text(metadata(row.render({ song: { ...song, id: 'trk_kugou_1234', source: 'kugou' } }))), '周杰伦 · KG');
  assert.equal(text(metadata(row.render({ song: { ...song, id: 'trk_loc_1234', source: 'local' } }))), '周杰伦 · R2');
  row.unmount();
});

const findRowContainer = element => String(element?.props?.className || '').split(/\s+/u).includes('track-row')
  ? element : children(element).map(findRowContainer).find(Boolean);

test('unavailable songs grey out without inline reason copy and remain selectable for management', () => {
  const row = trackRow();
  const unavailable = { ...song, availability: { status: 'auth_expired' } };
  const selected = [];
  const played = [];
  const props = { song: unavailable, variant: 'detail', preferAlbum: false, playSong: track => played.push(track.id) };
  let tree = row.render(props);
  assert.match(findRowContainer(tree).props.className, /opacity-55/u);
  assert.equal(findRowContainer(tree).props.title, '音源授权已过期');
  assert.doesNotMatch(text(metadata(tree)), /音源授权已过期|音源已停用|暂时无法播放/u);
  assert.match(text(metadata(tree)), /YT/u);
  assert.match(text(metadata(tree)), /葉惠美/u);
  const playButton = mainAction(tree);
  assert.equal(playButton.props.disabled, true);
  assert.match(playButton.props['aria-label'], /音源授权已过期/u);
  playButton.props.onClick();
  assert.deepEqual(played, []);

  tree = row.render({ ...props, selectable: true, selected: true, onToggleSelect: track => selected.push(track.id) });
  assert.match(findRowContainer(tree).props.className, /opacity-55/u, 'grey-out persists in multi-select mode');
  const select = mainAction(tree);
  assert.equal(select.props.disabled, false);
  assert.equal(select.props['aria-pressed'], true);
  select.props.onClick();
  assert.deepEqual(selected, [song.id]);
  assert.deepEqual(played, []);
  row.unmount();
});

test('track rows show sources only for mixed lists unless explicitly forced', () => {
  const row = trackRow();
  const local = { ...song, id: 'trk_loc_1234', source: 'local' };
  assert.match(text(metadata(row.render({ song, songs: [song, local] }))), /· YT/u);
  assert.doesNotMatch(text(metadata(row.render({ song, songs: [song] }))), /\bYT\b/u);
  assert.match(text(metadata(row.render({ song, songs: [song], showTrackSource: true }))), /· YT/u);
  assert.doesNotMatch(text(metadata(row.render({ song, songs: [song, local], showTrackSource: false }))), /\bYT\b/u);
  assert.doesNotMatch(text(metadata(row.render({ song, songs: [] }))), /\bYT\b/u,
    'an empty playable queue must not fall back to showing a source label');
  row.unmount();
});

test('track rows respect the local source badge preference except when showSource is explicitly true', () => {
  let showBadges = false;
  const row = createBackgroundModuleHarness({ file: new URL('./TrackRow.jsx', import.meta.url), globals: {}, modules: {
    '../i18n/index.js': { t: value => value, useLocale: () => 'zh', localizeUnknownArtist: value => value,
      localizeUnknownTitle: value => value, formatPlayCount: value => value },
    'lucide-react': {}, './LazyImage': 'image', './catalog/SongActionsMenu.jsx': 'menu',
    '../store/usePlayerStore': { usePlayerStore: select => select({ isBuffering: false }) },
    '../store/sourceBadgePreference.js': { useShowSourceBadges: () => showBadges },
    '../hooks/usePageActivity.js': { usePageActivity: () => true },
  } });
  const local = { ...song, id: 'trk_loc_1234', source: 'local' };
  assert.doesNotMatch(text(metadata(row.render({ song, songs: [song, local] }))), /\bYT\b/u);
  assert.doesNotMatch(text(metadata(row.render({ song, songs: [song, local], showTrackSource: true }))), /\bYT\b/u);
  assert.match(text(metadata(row.render({ song, songs: [song, local], showSource: true }))), /· YT/u);
  showBadges = true;
  assert.match(text(metadata(row.render({ song, songs: [song, local] }))), /· YT/u);
  row.unmount();
});
