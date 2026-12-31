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

function trackRowWithStore(playerState) {
  const usePlayerStore = select => select({ isBuffering: false });
  usePlayerStore.getState = () => playerState;
  return createBackgroundModuleHarness({ file: new URL('./TrackRow.jsx', import.meta.url), globals: {}, modules: {
    '../i18n/index.js': { t: value => value, useLocale: () => 'zh', localizeUnknownArtist: value => value,
      localizeUnknownTitle: value => value, formatPlayCount: value => value },
    'lucide-react': {}, './LazyImage': 'image', './catalog/SongActionsMenu.jsx': 'menu',
    '../store/usePlayerStore': { usePlayerStore },
    '../hooks/usePageActivity.js': { usePageActivity: () => true },
  } });
}

const findNode = (element, predicate) => (element != null && predicate(element))
  ? element
  : children(element).map(child => findNode(child, predicate)).find(Boolean);
const menuTrigger = element => findNode(element, node => node?.props?.['aria-haspopup'] === 'menu');
const openMenu = (row, props) => {
  const tree = row.render(props);
  menuTrigger(tree).props.onClick({ stopPropagation() {} });
  return findNode(row.render(props), node => node?.type === 'menu');
};

test('feed playContext routes both row click and menu play to A2 playSingleAsNext and forwards onInsertNext without search mode', () => {
  const a2Played = [];
  const collectionPlayed = [];
  const insertNext = [];
  const playerState = { playSingleAsNext: target => { a2Played.push(target); return true; } };
  const row = trackRowWithStore(playerState);
  const songs = [song, { ...song, id: 'trk_loc_next' }];
  const props = {
    song,
    songs,
    playContext: 'feed',
    playSong: (...args) => collectionPlayed.push(args),
    onInsertNext: target => insertNext.push(target),
  };

  mainAction(row.render(props)).props.onClick({ stopPropagation() {} });
  assert.deepEqual(a2Played, [song]);
  assert.deepEqual(collectionPlayed, []);

  const menu = openMenu(row, props);
  assert.ok(menu, 'row menu renders');
  assert.equal(typeof menu.props.onInsertNext, 'function');
  menu.props.onPlay(song);
  assert.deepEqual(a2Played, [song, song]);
  assert.deepEqual(collectionPlayed, [], 'feed menu play must not replace the queue via playSong');
  menu.props.onInsertNext(song);
  assert.deepEqual(insertNext, [song]);

  const moreButton = menuTrigger(row.render(props));
  assert.equal(moreButton.props.title, '歌曲选项', 'feed playContext must not enable isSearchMode');
  assert.equal(moreButton.props['aria-label'], '歌曲选项：{p0}');
  row.unmount();
});

test('default collection playContext keeps row click and menu play on A1 playSong(song, songs)', () => {
  const a2Played = [];
  const collectionPlayed = [];
  const insertNext = [];
  const playerState = { playSingleAsNext: target => { a2Played.push(target); return true; } };
  const row = trackRowWithStore(playerState);
  const songs = [song];
  const props = {
    song,
    songs,
    playSong: (...args) => collectionPlayed.push(args),
    onInsertNext: target => insertNext.push(target),
  };

  mainAction(row.render(props)).props.onClick({ stopPropagation() {} });
  assert.deepEqual(collectionPlayed, [[song, songs]]);
  assert.deepEqual(a2Played, []);

  const menu = openMenu(row, props);
  menu.props.onPlay(song);
  assert.deepEqual(collectionPlayed, [[song, songs], [song, songs]]);
  assert.deepEqual(a2Played, [], 'collection menu play must stay A1');
  assert.equal(typeof menu.props.onInsertNext, 'function');
  menu.props.onInsertNext(song);
  assert.deepEqual(insertNext, [song]);
  row.unmount();
});

test('collection TrackRow forwards verified raw index as queueIndex and skips mismatched index props', () => {
  const calls = [];
  const row = trackRowWithStore({ playSingleAsNext() {} });
  const a1 = { ...song, title: 'a1' };
  const a2 = { ...song, title: 'a2' };
  const songs = [a1, a2];

  mainAction(row.render({ song: a2, songs, index: 1, playSong: (...args) => calls.push(args) }))
    .props.onClick({ stopPropagation() {} });
  assert.equal(calls.at(-1)[0], a2);
  assert.equal(calls.at(-1)[1], songs);
  assert.equal(calls.at(-1)[2]?.queueIndex, 1);

  // index from another list (songs[index] !== song) must not pass a wrong queueIndex.
  mainAction(row.render({ song: a2, songs, index: 0, playSong: (...args) => calls.push(args) }))
    .props.onClick({ stopPropagation() {} });
  assert.deepEqual(calls.at(-1), [a2, songs]);
  row.unmount();
});

test('feed playContext respects non-playable songs on row click', () => {
  const a2Played = [];
  const row = trackRowWithStore({ playSingleAsNext: target => a2Played.push(target) });
  const unavailable = { ...song, availability: { status: 'source_disabled' } };
  const button = mainAction(row.render({ song: unavailable, songs: [unavailable], playContext: 'feed' }));
  assert.equal(button.props.disabled, true);
  button.props.onClick({ stopPropagation() {} });
  assert.deepEqual(a2Played, []);
  row.unmount();
});
