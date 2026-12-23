import test from 'node:test';
import assert from 'node:assert/strict';
import { createBackgroundModuleHarness } from '../../test/fullscreenBackgroundHarness.js';
const nodes = tree => tree && typeof tree === 'object' ? [tree, ...(tree.props?.children || []).flat(Infinity).flatMap(nodes)] : [];
const translate = (value, args = {}) => value.replace(/\{(\w+)\}/gu, (_, key) => args[key] ?? '');
const fixture = () => createBackgroundModuleHarness({ file: new URL('./SearchTrackRow.jsx', import.meta.url), exportName: 'SearchTrackRow',
  modules: {
    '../../utils/musicSource.js': {
      isYouTubeEntity: song => song.source === 'youtube',
      isExternalEntity: song => Boolean(song.source && song.source !== 'local' && song.source !== 'r2'),
      parseEntitySource: song => song?.source || null,
      artistFromSong: (song, name = song?.artist || '') => {
        const match = (song?.artists || []).find(artist => artist.name === name) || (song?.artists || [])[0];
        return {
          name, coverUrl: song?.cover_url,
          ...(match?.id || song?.artistId ? { id: match?.id || song?.artistId } : {}),
          ...(match?.source || song?.source ? { source: match?.source || song?.source } : {}),
        };
      },
      SOURCE_LABELS: { youtube: 'YouTube Music', kugou: '酷狗音乐' },
      SOURCE_SHORT_LABELS: { youtube: 'YT', kugou: 'KG' },
      canReferenceAccountSong: () => true,
    },
    '../../i18n/index.js': { t: translate }, 'lucide-react': { MoreHorizontal: 'more', Check: 'check' },
    '../LazyImage': 'image', '../catalog/SongActionsMenu.jsx': 'menu', './HighlightText': { HighlightText: 'highlight' },
  }, globals: {} });

test('search renders the provider display title while play and selection receive the untouched song', () => {
  const h = fixture(), calls = [], song = Object.freeze({ id: 'yt:3yaab2_EEHM', source: 'youtube',
    title: '愛♡スクリ～ム！ - AI SCREAM!', displayTitle: '愛♡スクリ～ム！', artist: 'AiScReam' });
  const songs = [song];
  const props = { song, songs, onPlay: (...args) => calls.push(args), onToggleBulkSelection: (...args) => calls.push(args) };
  let all = nodes(h.render(props));
  assert.equal(all.find(n => n.type === 'highlight').props.text, song.displayTitle);
  const metaNode = all.find(n => typeof n.props?.className === 'string' && n.props.className.includes('track-row__meta'));
  assert.ok(nodes(metaNode).some(n => typeof n === 'string' ? false : [n.props?.children].flat(Infinity).join('').includes('· YT')));
  const play = all.find(n => n.props?.className === 'track-row__main-action');
  assert.ok(play.props['aria-label'].includes(song.displayTitle));
  assert.ok(!play.props['aria-label'].includes('AI SCREAM!'));
  play.props.onClick({}); assert.equal(calls[0][0], song); assert.equal(calls[0][1], songs);
  all = nodes(h.render({ ...props, isBulkSelecting: true }));
  all.find(n => n.props?.className === 'track-row__main-action').props.onClick({});
  assert.equal(calls[1][0], song); assert.equal(song.title, '愛♡スクリ～ム！ - AI SCREAM!');
  h.unmount();
});

test('missing or empty display names fall back and local songs retain their title', () => {
  const h = fixture();
  for (const song of [{ source: 'youtube', displayTitle: '' }, { source: 'youtube', displayTitle: '  ' },
    { source: 'youtube' }, { source: 'local', displayTitle: 'Should not replace' }]) {
    const all = nodes(h.render({ song: { id: 'one', title: 'Original', ...song }, songs: [] }));
    assert.equal(all.find(n => n.type === 'highlight').props.text, 'Original');
  }
  h.unmount();
});

test('search track rows omit language badges for local and external songs', () => {
  const h = fixture();
  for (const song of [
    { id: 'loc-1', source: 'local', title: '晴天', artist: '周杰伦', language: 'zh' },
    { id: 'trk_kugou_32100650', source: 'kugou', title: '晴天', artist: '周杰伦', language: 'zh' },
    { id: 'trk_youtube_abc12345678', source: 'youtube', title: 'Idol', artist: 'YOASOBI', language: 'en' },
  ]) {
    const all = nodes(h.render({ song, songs: [song] }));
    assert.equal(
      all.some(n => typeof n.props?.className === 'string' && n.props.className.includes('search-type-badge')),
      false,
    );
  }
  h.unmount();
});

test('search track rows hide the redundant source label when requested', () => {
  const h = fixture();
  const plainText = tree => typeof tree === 'string' ? tree
    : [tree?.props?.children].flat(Infinity).filter(child => child != null).map(plainText).join('');
  const song = { id: 'trk_kugou_1', source: 'kugou', title: '晴天', artist: '周杰伦', album: '叶惠美', albumId: 'alb_kugou_1' };
  const metaOf = tree => {
    const walk = node => {
      if (!node || typeof node !== 'object') return null;
      if (typeof node.props?.className === 'string' && node.props.className.includes('track-row__meta')) return node;
      return [node.props?.children].flat(Infinity).map(walk).find(Boolean) || null;
    };
    return walk(tree);
  };
  const visible = metaOf(h.render({ song, songs: [song], showSource: true }));
  assert.equal(plainText(visible).includes('KG'), true);
  const hidden = metaOf(h.render({ song, songs: [song], showSource: false }));
  assert.equal(plainText(hidden).includes('KG'), false);
  const hiddenNodes = nodes(hidden);
  assert.ok(hiddenNodes.some(node => node.type === 'highlight' && node.props.text === '周杰伦'));
  assert.ok(hiddenNodes.some(node => node.type === 'highlight' && node.props.text === '叶惠美'));
  h.unmount();
});

test('duet credits navigate per position with identical artist names and album links open albums', () => {
  const h = fixture();
  const calls = [];
  const song = {
    id: 'trk_kugou_42', source: 'kugou', title: '合唱', artist: '同名 / 同名',
    artists: [
      { id: 'art_kugou_1', name: '同名', source: 'kugou' },
      { id: 'art_kugou_2', name: '同名', source: 'kugou' },
    ],
    album: '叶惠美', albumId: 'alb_kugou_9',
  };
  const tree = h.render({
    song, songs: [song],
    onOpenArtist: artist => calls.push(['artist', artist.id, artist.name, artist.source]),
    onOpenAlbum: albumId => calls.push(['album', albumId]),
  });
  const all = nodes(tree);
  const artistButtons = all.filter(node => node.type === 'button' && node.props.title === '查看歌手');
  assert.equal(artistButtons.length, 2);
  artistButtons[0].props.onClick({ stopPropagation() {} });
  artistButtons[1].props.onClick({ stopPropagation() {} });
  assert.deepEqual(calls.slice(0, 2), [
    ['artist', 'art_kugou_1', '同名', 'kugou'],
    ['artist', 'art_kugou_2', '同名', 'kugou'],
  ]);
  const albumButton = all.find(node => node.type === 'button' && node.props.title === '查看专辑');
  assert.ok(albumButton);
  albumButton.props.onClick({ stopPropagation() {} });
  assert.deepEqual(calls.at(-1), ['album', 'alb_kugou_9']);
  h.unmount();
});

test('artist and album buttons sit above the row action overlay and become inert while selecting', () => {
  const h = fixture();
  const song = {
    id: 'trk_kugou_7', source: 'kugou', title: '合唱', artist: '周杰伦 / 费玉清',
    artists: [
      { id: 'art_kugou_1', name: '周杰伦', source: 'kugou' },
      { id: 'art_kugou_2', name: '费玉清', source: 'kugou' },
    ],
    album: '依然范特西', albumId: 'alb_kugou_9',
  };
  const baseProps = {
    song, songs: [song],
    onOpenArtist: () => {}, onOpenAlbum: () => {},
    onToggleBulkSelection: () => {},
  };
  const buttons = nodes(h.render(baseProps)).filter(node =>
    node.type === 'button' && (node.props.title === '查看歌手' || node.props.title === '查看专辑'));
  assert.equal(buttons.length, 3);
  for (const button of buttons) {
    const className = String(button.props.className || '');
    assert.ok(className.split(/\s+/u).includes('relative'), className);
    assert.ok(className.split(/\s+/u).includes('z-10'), className);
    assert.ok(className.split(/\s+/u).includes('cursor-pointer'), className);
  }
  const selectingTree = h.render({ ...baseProps, isBulkSelecting: true });
  const selectingNodes = nodes(selectingTree);
  assert.equal(selectingNodes.some(node => node.type === 'button'
    && (node.props.title === '查看歌手' || node.props.title === '查看专辑')), false);
  for (const name of ['周杰伦', '费玉清', '依然范特西']) {
    assert.ok(selectingNodes.some(node => node.type === 'highlight' && node.props.text === name), name);
  }
  h.unmount();
});
