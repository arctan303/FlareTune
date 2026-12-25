import test from 'node:test';
import assert from 'node:assert/strict';
import { createBackgroundModuleHarness } from '../../test/fullscreenBackgroundHarness.js';
const nodes = tree => tree && typeof tree === 'object' ? [tree, ...(tree.props?.children || []).flat(Infinity).flatMap(nodes)] : [];
const translate = (value, args = {}) => value.replace(/\{(\w+)\}/gu, (_, key) => args[key] ?? '');
const fixture = () => createBackgroundModuleHarness({ file: new URL('../TrackRow.jsx', import.meta.url), exportName: 'TrackRow',
  modules: {
    '../utils/musicSource.js': {
      isYouTubeEntity: song => song.source === 'youtube',
      isExternalEntity: song => Boolean(song.source && song.source !== 'local' && song.source !== 'r2'),
      parseEntitySource: song => song?.source || null,
      listHasMixedSources: () => true,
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
    '../utils/catalogIdentity.js': { trackSourceLabel: song => song?.source === 'kugou' ? 'KG' : song?.source === 'youtube' ? 'YT' : '' },
    '../utils.js': { formatDuration: s => String(s), isPlayableSong: () => true },
    '../i18n/index.js': { t: translate, useLocale: () => 'zh', formatPlayCount: String, localizeUnknownArtist: v => v, localizeUnknownTitle: v => v },
    'lucide-react': { MoreVertical: 'more', Check: 'check', Loader2: 'loader' },
    './LazyImage': 'image', './catalog/SongActionsMenu.jsx': 'menu', './search/HighlightText.jsx': { HighlightText: 'highlight' },
    '../store/usePlayerStore': { usePlayerStore: fn => fn({ isBuffering: false }) },
    '../hooks/usePageActivity.js': { usePageActivity: () => true },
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
    const all = nodes(h.render({ song: { id: 'one', title: 'Original', ...song }, songs: [], onPlay() {} }));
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
    const all = nodes(h.render({ song, songs: [song], onPlay() {} }));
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
  const visible = metaOf(h.render({ song, songs: [song], showSource: true, onPlay() {} }));
  assert.equal(plainText(visible).includes('KG'), true);
  const hidden = metaOf(h.render({ song, songs: [song], showSource: false, onPlay() {} }));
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

test('unavailable search songs grey out with tooltip/aria reason, disable play but remain selectable', () => {
  const h = fixture(), played = [], selected = [];
  const unavailable = { id: 'trk_youtube_grey1', source: 'youtube', title: '灰歌', artist: '歌手',
    album: '专辑', audio_url: '/media/yt-grey1', availability: { status: 'source_disabled', reason: 'SOURCE_DISABLED' } };
  const props = { song: unavailable, songs: [unavailable], onPlay: (...args) => played.push(args),
    onToggleBulkSelection: (...args) => selected.push(args) };

  let all = nodes(h.render(props));
  const rowContainer = all.find(n => typeof n.props?.className === 'string' && n.props.className.includes('track-row'));
  const mainAction = all.find(n => n.props?.className === 'track-row__main-action');
  assert.match(rowContainer.props.className, /opacity-55/);
  assert.equal(rowContainer.props.title, '音源已停用');
  const metaNode = all.find(n => typeof n.props?.className === 'string' && n.props.className.includes('track-row__meta'));
  assert.ok(nodes(metaNode).some(n => typeof n === 'object' && String(n.props?.children || '').includes('YT')), 'subtitle keeps YT source');
  assert.equal(mainAction.props.disabled, true);
  assert.match(mainAction.props['aria-label'], /音源已停用/);
  mainAction.props.onClick({});
  assert.equal(played.length, 0, 'grey row does not invoke onPlay');

  all = nodes(h.render({ ...props, isBulkSelecting: true, isBulkSelected: true }));
  const selectMain = all.find(n => n.props?.className === 'track-row__main-action');
  assert.equal(selectMain.props.disabled, false, 'multi-select keeps grey row selectable');
  selectMain.props.onClick({});
  assert.equal(selected.length, 1);
  h.unmount();
});

test('search rows follow live source availability changes from the shared store', () => {
  const h = fixture();
  const availability = h.load(new URL('../../services/sourceAvailability.js', import.meta.url)).exports;
  const song = { id: 'trk_youtube_dyn1', source: 'youtube', title: '动态灰歌', artist: '歌手',
    album: '专辑', audio_url: '/media/yt-dyn1' };
  const props = { song, songs: [song], onPlay() {} };
  const rowOf = tree => nodes(tree).find(n => typeof n.props?.className === 'string'
    && n.props.className.split(/\s+/u).includes('track-row'));
  const mainOf = tree => nodes(tree).find(n => n.props?.className === 'track-row__main-action');

  let tree = h.render(props);
  assert.doesNotMatch(rowOf(tree).props.className, /opacity-55/u);
  assert.notEqual(mainOf(tree).props.disabled, true);

  // 关闭 YT 源：无需重新拉取结果，已渲染的行应订阅到变更并置灰。
  availability.applySourceStatus('youtube', { enabled: false });
  tree = h.render(props);
  assert.match(rowOf(tree).props.className, /opacity-55/u);
  assert.equal(rowOf(tree).props.title, '音源已停用');
  assert.equal(mainOf(tree).props.disabled, true);
  assert.match(mainOf(tree).props['aria-label'], /音源已停用/u);

  // 重新启用并确认就绪：行恢复可播外观。
  availability.applySourceStatus('youtube', { enabled: true, status: 'ready', connected: true });
  tree = h.render(props);
  assert.doesNotMatch(rowOf(tree).props.className, /opacity-55/u);
  assert.notEqual(mainOf(tree).props.disabled, true);
  h.unmount();
});
